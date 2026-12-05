import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { verifySession } from "@/lib/session";
import { getModerationState } from "@/lib/moderation";
import { getGalleryPost } from "@/app/actions/gallery";
import { Boxes, ArrowLeft } from "lucide-react";
import GalleryDetailClient from "./GalleryDetailClient";

export const dynamic = "force-dynamic";

// 상세 열람·무료 다운로드는 비로그인 포함 누구나. 업로드·내 클라우드 저장·구매·북마크·신고는 인증 회원만
// (회원 판별 isMember 는 getGalleryPost 가 내려주고, 본문 UI 가 게스트에게 로그인 안내를 띄운다).
export default async function GalleryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = verifySession((await cookies()).get("session")?.value);

  // 이용정지/차단 계정만 차단 페이지로 — 그 외에는 게스트도 그대로 상세를 본다.
  if (session && session !== "admin") {
    const profile = await prisma.profile.findUnique({ where: { creator_name: session } });
    if (profile && getModerationState(profile).isBlocked) redirect("/suspended");
  }

  const res = await getGalleryPost(id);
  if (!res.success || !res.post) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#FAF9F5] text-center p-6">
        <div className="w-16 h-16 mb-5 rounded-2xl bg-[#F1EFE8] flex items-center justify-center">
          <Boxes className="text-neutral-400" size={30} />
        </div>
        <h1 className="text-xl font-black text-neutral-900 mb-2">게시물을 찾을 수 없습니다</h1>
        <p className="text-neutral-500 font-medium mb-6 max-w-md">{res.error || "삭제되었거나 존재하지 않는 블루프린트입니다."}</p>
        <Link href="/gallery" className="inline-flex items-center gap-2 px-5 py-2.5 bg-black hover:bg-neutral-800 text-white text-sm font-bold rounded-xl transition-colors">
          <ArrowLeft size={16} /> 갤러리로 돌아가기
        </Link>
      </div>
    );
  }

  return (
    <GalleryDetailClient
      post={res.post}
      isMember={res.isMember}
      isOwner={res.isOwner}
      isStaff={res.isStaff}
      isSuper={res.isSuper}
      hasMinecraft={res.hasMinecraft}
      alreadyDownloaded={res.alreadyDownloaded}
      alreadyReported={res.alreadyReported}
      bookmarked={res.bookmarked}
      purchased={res.purchased}
      canDownload={res.canDownload}
    />
  );
}
