import { lstat, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";

export type MapSourceStamp = { region: string; external?: string };
export const sourceIdentity = (info: Pick<Stats, "dev" | "ino" | "size" | "mtimeMs" | "ctimeMs">) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;

/** A stat-based freshness hint is conservative: missing, linked, or changed files discard the hint. */
export async function currentSourceIdentity(file: string): Promise<string | null> {
  try {
    const before = await lstat(file);
    if (!before.isFile() || before.isSymbolicLink() || path.relative(path.resolve(file), await realpath(file)) !== "") return null;
    const after = await lstat(file);
    return sourceIdentity(before) === sourceIdentity(after) ? sourceIdentity(after) : null;
  } catch { return null; }
}

export function validSourceStamp(value: unknown): value is MapSourceStamp {
  if (!value || typeof value !== "object") return false;
  const stamp = value as MapSourceStamp;
  return typeof stamp.region === "string" && stamp.region.length > 0 && stamp.region.length <= 256 &&
    (stamp.external === undefined || typeof stamp.external === "string" && stamp.external.length > 0 && stamp.external.length <= 256);
}
