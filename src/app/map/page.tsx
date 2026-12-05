import type { Metadata } from "next";
import Link from "next/link";
import DynmapFrame from "@/components/DynmapFrame";
import { mapTilesEnabled } from "@/lib/map-tiles/server";
import TileMapExplorer from "./TileMapExplorer";

export const metadata: Metadata = {
  title: "월드 지도 | BlockCanvas", description: "BlockCanvas 월드를 지도로 둘러보세요.", robots: { index: false, follow: false },
};

/**
 * The world map. With the tile map on (BLOCKCANVAS_MAP_TILES=1) it is TileMapExplorer, with online players;
 * otherwise Dynmap. Links keep working either way: world, x, y, z and Dynmap's zoom (map: Dynmap's view).
 */
export default async function MapPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const number = (key: string) => typeof params[key] === "string" && params[key].trim() ? Number(params[key]) : undefined;
  const world = typeof params.world === "string" ? params.world : undefined, map = typeof params.map === "string" ? params.map : undefined;
  if (mapTilesEnabled()) return <TileMapExplorer world={world} x={number("x")} y={number("y")} z={number("z")} zoom={number("zoom")} map={map} />;
  return <main className="flex h-dvh min-h-[400px] flex-col bg-white">
    <header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 text-sm">
      <Link href="/" className="font-semibold">BlockCanvas</Link><span className="text-neutral-600">월드 지도 · Dynmap</span>
    </header>
    <DynmapFrame world={world} x={number("x")} y={number("y")} z={number("z")} zoom={number("zoom")} map={map} className="min-h-0 flex-1" showWorldSelector showPlots />
  </main>;
}
