"use client";

import { useCallback, useEffect, useState } from "react";
import type { MapPlotOverlay } from "@/lib/map-explorer";
import { clientMapRequests, type MapClientRequestLease } from "@/lib/native-map/client-request-queue";

const PLOT_WORLDS = new Set(["plotworld", "plot_300", "plot_500", "plot_1000"]);
const EMPTY_PLOTS: MapPlotOverlay[] = [];
type Result = { world: string; attempt: number; plots: MapPlotOverlay[]; error: string };

export function useNativeMapPlots(world: string | undefined, enabled: boolean) {
  const [result, setResult] = useState<Result>({ world: "", attempt: -1, plots: [], error: "" });
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  const supported = !!world && PLOT_WORLDS.has(world);

  useEffect(() => {
    if (!enabled || !supported || !world) return;
    let canceled = false, running = false;
    const controller = new AbortController();
    const load = async () => {
      if (running) return;
      running = true;
      let lease: MapClientRequestLease | undefined, response: Response | undefined;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      try {
        lease = await clientMapRequests.acquire("control", signal);
        if (canceled || signal.aborted) return;
        response = await fetch(`/api/map/plots?world=${encodeURIComponent(world)}`, { cache: "no-store", signal });
        lease.observe(response);
        if (!response.ok) throw new Error("플롯 정보를 연결하지 못했습니다. 서버 연동 후 자동으로 다시 확인합니다.");
        const data = await response.json() as { plots: MapPlotOverlay[] };
        if (!Array.isArray(data.plots)) throw new Error("플롯 정보를 확인하지 못했습니다.");
        if (!canceled) setResult({ world, attempt, plots: data.plots, error: "" });
      } catch (error) {
        if (!canceled) setResult({ world, attempt, plots: [], error: error instanceof Error ? error.message : "플롯 정보를 불러오지 못했습니다." });
      } finally {
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
        lease?.release(); running = false;
      }
    };
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => { canceled = true; controller.abort(); clearInterval(timer); };
  }, [world, enabled, supported, attempt]);

  const current = enabled && supported && result.world === world && result.attempt === attempt;
  return {
    plots: current ? result.plots : EMPTY_PLOTS,
    error: current ? result.error : "",
    loading: enabled && supported && !current,
    refresh,
  };
}
