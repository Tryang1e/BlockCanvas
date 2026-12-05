import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import TileWorldMap from "@/components/dashboard/TileWorldMap";
import { mapTilesEnabled } from "@/lib/map-tiles/server";
import { getSharedMapWorld } from "@/lib/native-map/catalog";

// 지도 링크 공유 페이지: 링크(소유자가 건축 대시보드에서 만든 것, src/app/actions/worldMapShare.ts)를 받은 사람이
// 로그인 없이 그 월드의 웹 지도만 둘러본다. 지도 요청마다 링크의 token 이 같이 가고(X-Map-Share), 타일 API 가
// 매번 다시 판정한다 — 공유를 끄거나 새 링크로 바꾸면 열린 지도도 곧 더 불러오지 못한다.

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ token: string }> };

/** 링크가 여는 월드(요청마다 한 번: 메타데이터와 페이지가 같이 쓴다). 웹 지도가 꺼져 있으면 아무 링크도 안 열린다. */
const sharedWorld = cache(async (token: string) => mapTilesEnabled() ? getSharedMapWorld(token) : null);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const world = await sharedWorld((await params).token);
  return {
    title: world ? `${world.title} 지도 | BlockCanvas` : "공유된 지도 | BlockCanvas",
    robots: { index: false, follow: false },
    // 주소에 든 token 이 다른 사이트로 넘어가지 않게.
    referrer: "no-referrer",
  };
}

export default async function SharedMapPage({ params }: Props) {
  const { token } = await params;
  const world = await sharedWorld(token);
  if (!world) notFound();
  return <main className="flex h-dvh min-h-[400px] flex-col bg-neutral-50">
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-neutral-200 bg-white px-4 py-3 text-sm">
      <Link href="/" className="shrink-0 font-semibold">BlockCanvas</Link>
      <span className="min-w-0 truncate text-neutral-600">{world.title} · 공유된 지도 (보기 전용)</span>
    </header>
    <div className="min-h-0 flex-1 p-2 sm:p-4">
      <TileWorldMap world={world.name} x={world.center.x} z={world.center.z} title={world.title} share={token} frameClassName="h-full" className="h-full" />
    </div>
  </main>;
}
