"use client";

import DynmapFrame from "@/components/DynmapFrame";
import type { MapPlayerAction } from "./MapPlayerContextMenu";

type Purchase = (plotId: string, world: string) => Promise<{ success: boolean; message?: string; error?: string }>;

// Keep dashboard callers compatible while the optional Minecraft website integration is disabled.
export default function EmbeddedWorldMap({ world, x, z, focusKey, className = "h-[460px]", title, active = true, onMarketCount, plotWorldsOnly = false, showPlots = false }: {
  world: string; x?: number; z?: number; focusKey?: string | number; className?: string;
  plotWorldsOnly?: boolean; showPlots?: boolean; onMarketCount?: (count: number | null) => void;
  playerActions?: MapPlayerAction[] | ((player: string) => MapPlayerAction[]);
  title?: string; onClaim?: Purchase; onBuyAuction?: Purchase; onManage?: (plotId: string, world: string) => void;
  readOnly?: boolean; balance?: number | null; active?: boolean;
}) {
  return <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
    <DynmapFrame world={world} x={x} z={z} focusKey={focusKey} y={64} title={title} className={className} active={active} plotWorldsOnly={plotWorldsOnly} showPlots={showPlots} onMarketCount={onMarketCount} />
  </div>;
}
