import type { Metadata } from "next";
import { notFound } from "next/navigation";
import TileMapViewer from "./TileMapViewer";

export const metadata: Metadata = {
  title: "월드 지도 (시험) | BlockCanvas",
  description: "새 지도 렌더러 시제품",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

/** Prototype of the tile map renderer; exists only while BLOCKCANVAS_MAP_TILES=1. */
export default async function MapBetaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.BLOCKCANVAS_MAP_TILES !== "1") notFound();
  const params = await searchParams;
  return <TileMapViewer initialWorld={typeof params.world === "string" ? params.world : undefined} />;
}
