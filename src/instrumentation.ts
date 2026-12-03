import { nativeMapEnabled } from "./lib/map-provider";

export async function register() {
  if (nativeMapEnabled() && process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build" &&
    (process.env.BLOCKCANVAS_MAP_PREBUILD === "1" || process.env.BLOCKCANVAS_MAP_COMPILER === "1")) {
    const { startNativeMapPrebuild } = await import("./lib/native-map/prebuild-runtime");
    startNativeMapPrebuild();
  }
}
