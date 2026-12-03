import { createHash } from "node:crypto";
import { isIP } from "node:net";

/**
 * The /64 network of an IPv6 address as four 4-digit groups, or the address itself for IPv4 and
 * IPv4-mapped IPv6. One subscriber usually holds a whole /64, so per-address identities would let a
 * single client mint billions of fresh anonymous identities (and fill every per-viewer table).
 */
function addressIdentity(address: string): string | null {
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;
  const bare = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (mapped) return mapped[1];
  // Expand "::" (an embedded IPv4 tail counts as two groups), then keep the first four groups.
  const [head, tail] = bare.includes("::") ? bare.split("::") : [bare, null];
  const groups = (part: string | null) => (part ? part.split(":") : []);
  const width = (list: string[]) => list.reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);
  const left = groups(head), right = groups(tail);
  const full = tail === null ? left : [...left, ...new Array(Math.max(0, 8 - width(left) - width(right))).fill("0"), ...right];
  if (full.length < 4) return null;
  return full.slice(0, 4).map(group => group.padStart(4, "0")).join(":") + "::/64";
}

/** One anonymous identity across maps and file downloads; only trust sanitized proxy headers. */
export function guestTransferKey(request: Request): string {
  const address = process.env.BLOCKCANVAS_MAP_TRUST_PROXY === "1"
    ? (request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip")
      || request.headers.get("x-forwarded-for")?.split(",")[0] || "").trim() : "";
  const identity = addressIdentity(address);
  return identity ? `guest:${createHash("sha256").update(identity).digest("hex")}` : "guest:shared";
}
