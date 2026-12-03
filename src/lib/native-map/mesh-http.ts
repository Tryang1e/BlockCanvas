export type MeshEncoding = "br" | "gzip" | "identity";

/** One geometry revision across lossless HTTP representations; authorization is still mandatory. */
export function meshETag(assetsRevision: string, revision: string) {
  return `W/"${assetsRevision}:${revision}"`;
}

export function matchesMeshETag(header: string | null | undefined, assetsRevision: string, revision: string) {
  if (!header || header.length > 1024) return false;
  const expected = `"${assetsRevision}:${revision}"`;
  return header.split(",").some(tag => tag.trim().replace(/^W\//, "") === expected);
}

/** Prefer the smallest prebuilt representation at equal quality; never ignore q=0. */
export function selectMeshEncoding(header: string | null): MeshEncoding | null {
  if (!header) return "identity";
  const accepted = new Map<string, number>();
  for (const entry of header.toLowerCase().slice(0, 4096).split(",")) {
    const [name, ...parameters] = entry.trim().split(";");
    if (!["br", "gzip", "identity", "*"].includes(name)) continue;
    let quality = 1;
    for (const parameter of parameters) {
      if (!parameter.trim().startsWith("q=")) continue;
      const raw = parameter.trim().slice(2);
      quality = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw) ? Number(raw) : 0;
    }
    accepted.set(name, quality);
  }
  const quality = (encoding: MeshEncoding) => accepted.get(encoding) ??
    (encoding === "identity" ? (accepted.get("*") === 0 ? 0 : 1) : accepted.get("*") ?? 0);
  let chosen: MeshEncoding | null = null, best = 0;
  for (const encoding of ["br", "gzip", "identity"] as const) {
    if (quality(encoding) > best) { best = quality(encoding); chosen = encoding; }
  }
  return chosen;
}
