/**
 * 블루프린트 갤러리 표지(webp) 재생성 백필 — 상하 반전 수정(lib/blueprintThumb flip()) 이전에 게시된
 * .bp 표지가 **거꾸로 구워진 채 디스크에 남아** 있어 이를 원본 .bp 에서 다시 굽는다.
 *
 * 배경: 표지는 게시 시점에 한 번 webp 로 구워 public/uploads/blueprints/<postId>.webp 에 저장된다(요청마다
 *       재생성하지 않음). 그래서 코드를 고쳐도 **기존 게시물 표지는 저절로 바뀌지 않는다** — 이 스크립트가 필요한 이유.
 *
 * 실행: npx tsx scripts/backfill-blueprint-covers.ts
 *   - 대상: ext=".bp" 게시물만. .schem 표지는 작성자가 올린 이미지라 반전과 무관 → 손대지 않는다.
 *   - **원본 .bp 에서 매번 새로 굽는다**(현재 webp 를 뒤집는 게 아님) → idempotent. 두 번 돌려도 두 번 뒤집히지 않는다.
 *   - 내장 썸네일이 없는 구버전 .bp(extractBpCover=null)는 표지가 '작성자 업로드' 폴백이므로 건너뛴다.
 *     (buildCoverWebp 가 내장 썸네일을 우선하고 없을 때만 업로드로 폴백하므로, 지금 non-null 이면
 *      그 게시물의 현재 표지는 Axiom 내장 = 뒤집힌 것이 확실하다.)
 *   - size=512 는 게시 경로(blueprintPublish.buildCoverWebp)와 반드시 같아야 한다 — 다르면 표지 해상도가 갈린다.
 *
 * ⚠ 이미 디스코드 웹훅으로 나간 게시 알림의 첨부 표지는 되돌릴 수 없다(첨부는 게시 시점 업로드). 웹만 정정된다.
 */
import fs from "fs/promises";
import { prisma } from "@/lib/prisma";
import { extractBpCover } from "@/lib/blueprintThumb";
import { galleryFileAbs, saveGalleryCover } from "@/lib/blueprintGallery";

async function main() {
  const posts = await prisma.blueprintPost.findMany({
    where: { ext: ".bp", cover_path: { not: null } },
    select: { id: true, title: true },
    orderBy: { created_at: "asc" },
  });
  console.log(`.bp 게시물 ${posts.length}건 표지 재생성 시작\n`);

  let done = 0, skipped = 0, failed = 0;
  for (const post of posts) {
    const abs = galleryFileAbs(post.id, ".bp");
    if (!abs) {
      console.warn(`  ⚠ ${post.title} — 잘못된 경로, 건너뜀`);
      failed++;
      continue;
    }
    let buf: Buffer;
    try {
      buf = await fs.readFile(abs);
    } catch {
      console.warn(`  ⚠ ${post.title} — 원본 .bp 없음(제거된 게시물?), 건너뜀`);
      failed++;
      continue;
    }
    const cover = await extractBpCover(buf, 512); // ← 게시 경로와 동일한 size
    if (!cover) {
      console.log(`  – ${post.title} — 내장 썸네일 없음(업로드 표지) → 유지`);
      skipped++;
      continue;
    }
    await saveGalleryCover(post.id, cover.webp);
    console.log(`  ✓ ${post.title} — 표지 재생성 (원본 ${cover.srcWidth}×${cover.srcHeight})`);
    done++;
  }

  console.log(`\n완료: 재생성 ${done} / 유지 ${skipped} / 실패 ${failed}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
