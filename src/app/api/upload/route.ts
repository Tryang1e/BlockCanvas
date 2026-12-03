import { NextResponse } from 'next/server';
import { constants, promises as fs } from 'fs';
import { randomUUID } from 'node:crypto';
import path from 'path';
import { sessionProfile } from '@/lib/server-auth';
import { rateLimit } from '@/lib/rate-limit';
import { optimizeImage, toWebpName } from '@/lib/image-optimize';
import { receiveMediaUpload, type ReceivedMedia } from '@/lib/media-upload';
import { acquireUploadSlot, UploadRequestError } from '@/lib/upload-request';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let release: (() => void) | null = null;
  let media: ReceivedMedia | undefined;
  try {
    // 로그인한 크리에이터만 업로드 허용 (익명 업로드 / 디스크 채우기 DoS 방지)
    // 🔒 M-3: verifySession → sessionProfile(=verifySessionFull + token_version 대조)로 승격.
    //    정지/영구차단은 token_version 을 올리므로, 제재된 유저의 구 세션이 계속 업로드하던 문제를 차단한다.
    const profile = await sessionProfile();
    if (!profile) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    }
    const session = profile.creator_name;

    // 업로드 남용(디스크 채우기 DoS) 완화: 사용자당 분당 40회. (정상 대량 업로드엔 넉넉)
    if (!rateLimit('upload:' + session, 40, 60 * 1000)) {
      return NextResponse.json({ error: '업로드 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { status: 429 });
    }

    release = acquireUploadSlot(profile.id);
    if (!release) {
      return NextResponse.json({ error: '진행 중인 업로드가 많습니다. 잠시 후 다시 시도해주세요.' }, { status: 429, headers: { 'Retry-After': '5' } });
    }
    // Multipart를 private 임시파일로 스트리밍. 인증/동시성 검사 후에만 바디를 읽는다.
    media = await receiveMediaUpload(request);

    // Generate safe distinct filename
    const uniqueSuffix = randomUUID();
    let safeName = media.name.replace(/[^a-zA-Z0-9.-]/g, '_').slice(-180);

    // If the file extension was normalized/corrected (e.g., clipboard pasted files with 'blob' or no extensions),
    // we safely append the corrected extension so it retains proper headers and loads correctly!
    if (media.correctedExtension) {
      const hasValidExtension = /\.(png|jpg|jpeg|gif|webp|mp4)$/i.test(safeName);
      if (!hasValidExtension) {
        safeName = `${safeName}.${media.correctedExtension}`;
      }
    }

    // 최대 50MB 이미지만 메모리로 읽어 최적화. 동영상/애니메이션 GIF는 디스크 복사만 한다.
    let optimizedBuffer: Buffer | undefined;
    if (media.mimeType !== 'video/mp4' && media.mimeType !== 'image/gif') {
      const opt = await optimizeImage(await fs.readFile(media.path), media.mimeType);
      if (opt.optimized) {
        safeName = toWebpName(safeName);
        optimizedBuffer = opt.buffer;
      }
    }
    const filename = `${uniqueSuffix}-${safeName}`;

    // Path maps to Next.js 'public' directory
    const uploadDir = path.join(process.cwd(), 'public/uploads/projects');

    // Ensure directory exists
    await fs.mkdir(uploadDir, { recursive: true });

    const filepath = path.join(uploadDir, filename);
    if (optimizedBuffer) await fs.writeFile(filepath, optimizedBuffer, { flag: 'wx' });
    else await fs.copyFile(media.path, filepath, constants.COPYFILE_EXCL);

    // Relative URL for Next Image component & src tags
    const publicUrl = `/uploads/projects/${filename}`;

    return NextResponse.json({ url: publicUrl });
  } catch (error: unknown) {
    if (error instanceof UploadRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Upload API Error:", error);
    return NextResponse.json({ error: '파일 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.' }, { status: 500 });
  } finally {
    try { await media?.cleanup(); }
    catch (error) { console.error('Upload temporary file cleanup failed:', error); }
    finally { release?.(); }
  }
}
