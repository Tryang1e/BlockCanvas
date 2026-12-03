import path from "node:path";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { getNativeMapStore } from "./store";
import { NativeMapZoneStore } from "./zone-store";

export function nativeMapZonesEnabled() { return process.env.BLOCKCANVAS_MAP_ZONES === "1"; }
const shared = globalThis as typeof globalThis & { __bcNativeMapZonesV1?: NativeMapZoneStore };
export function getNativeMapZoneStore() {
  return shared.__bcNativeMapZonesV1 ??= new NativeMapZoneStore({
    cacheDir: path.resolve(process.env.BLOCKCANVAS_MAP_CACHE_DIR || ".blockcanvas-map-cache"),
    sourceRoot: MC_SERVER_DIR, store: getNativeMapStore(MC_SERVER_DIR),
  });
}
