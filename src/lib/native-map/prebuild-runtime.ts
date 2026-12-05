import path from "node:path";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { listNativeMapPrebuildSources } from "./catalog";
import { getNativeMapStore } from "./store";
import { NativeMapPrebuilder } from "./prebuild";
import { getNativeMapZoneStore, nativeMapZonesEnabled } from "./zone-runtime";
import { zoneCoordinates } from "./zone-mesh";
import { mapCompilerCall, nativeMapCompilerEnabled } from "./compiler-client";
import type { CompilerHealth } from "./compiler-protocol";

const shared = globalThis as typeof globalThis & { __bcNativeMapPrebuilderV1?: NativeMapPrebuilder;
  __bcMapCompilerPublisher?: { health: CompilerHealth | null; timer: ReturnType<typeof setTimeout> | null; stopped: boolean } };
export function startNativeMapPrebuild() {
  if (nativeMapCompilerEnabled()) {
    if (shared.__bcMapCompilerPublisher) return null;
    const publisher = shared.__bcMapCompilerPublisher = { health: null as CompilerHealth | null, timer: null as ReturnType<typeof setTimeout> | null, stopped: false };
    const publish = async () => {
      let interval = 60_000;
      try { publisher.health = await mapCompilerCall("sources", { sources: await listNativeMapPrebuildSources() }); }
      catch { interval = 5000; }
      finally {
        if (!publisher.stopped) { publisher.timer = setTimeout(() => { void publish(); }, interval); publisher.timer.unref?.(); }
      }
    };
    void publish(); return null;
  }
  if (process.env.BLOCKCANVAS_MAP_PREBUILD !== "1") return null;
  const runner = shared.__bcNativeMapPrebuilderV1 ??= new NativeMapPrebuilder({
    cacheDir: path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache"),
    store: getNativeMapStore(MC_SERVER_DIR), sources: listNativeMapPrebuildSources,
    prepared: (directory, x, z) => {
      if (!nativeMapZonesEnabled()) return;
      const zone = zoneCoordinates(x, z);
      getNativeMapZoneStore().enqueue(directory, zone.zoneX, zone.zoneZ);
    },
  });
  runner.start(); return runner;
}
export function nativeMapPrebuildStatus(world: string) {
  if (nativeMapCompilerEnabled()) return shared.__bcMapCompilerPublisher?.health?.prebuild[world] ?? null;
  return shared.__bcNativeMapPrebuilderV1?.status(world) ?? null;
}
