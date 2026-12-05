export type MapProvider = "native" | "dynmap";
type MapEnvironment = Record<string, string | undefined>;

/** Read at request/startup time so switching providers does not launch the retired engine. */
export function mapProvider(env: MapEnvironment = process.env): MapProvider {
  return env.MAP_PROVIDER === "dynmap" ? "dynmap" : "native";
}

export function nativeMapEnabled(env: MapEnvironment = process.env): boolean {
  return mapProvider(env) === "native" && env.BLOCKCANVAS_NATIVE_MAP_ENABLED !== "0";
}
