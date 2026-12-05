/** Local-clock lease obtained only from an authenticated coverage response. */
export type CoverageProof = Readonly<{ revision: string; checkedAt: number; expiresAt: number; scope: string; world: string; assetsRevision: string }>;
export type CoverageContext = Pick<CoverageProof, "scope" | "world" | "assetsRevision">;
export type CoverageBinding = Readonly<CoverageContext & { revision: string }>;
export type CoverageProofResult = "accepted" | "changed" | "invalid";
export const COVERAGE_LIFETIME_MS = 90_000;
const HASH = /^[a-f0-9]{64}$/;
const WORLD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const matches = (a: CoverageContext, b: CoverageContext) => a.world === b.world && a.scope === b.scope && a.assetsRevision === b.assetsRevision;
const validContext = (value: CoverageContext) => WORLD.test(value.world) && HASH.test(value.scope) && HASH.test(value.assetsRevision);

/** Use request-start time, not receipt time, so network delay never extends server authority. */
export function parseCoverageProof(input: unknown, expected: CoverageContext, requestedAt: number, receivedAt = Date.now()): CoverageProof | null {
  if (!input || typeof input !== "object" || Array.isArray(input) || !validContext(expected) || !Number.isSafeInteger(requestedAt) ||
    !Number.isSafeInteger(receivedAt) || requestedAt > receivedAt) return null;
  const value = input as Record<string, unknown>;
  const checkedAt = value.checkedAt, expiresAt = value.expiresAt, serverNow = value.serverNow;
  if (value.version !== 1 || value.available !== true || value.world !== expected.world || value.cacheScope !== expected.scope ||
    value.assetsRevision !== expected.assetsRevision || typeof value.sourceRevision !== "string" || !HASH.test(value.sourceRevision) ||
    typeof checkedAt !== "number" || typeof expiresAt !== "number" || typeof serverNow !== "number" ||
    ![checkedAt, expiresAt, serverNow].every(n => Number.isSafeInteger(n) && n >= 0) || checkedAt > serverNow ||
    expiresAt <= serverNow || expiresAt - checkedAt > COVERAGE_LIFETIME_MS) return null;
  const proof = { ...expected, revision: value.sourceRevision, checkedAt: requestedAt - (serverNow - checkedAt), expiresAt: requestedAt + (expiresAt - serverNow) };
  return validProof(proof, receivedAt) ? Object.freeze(proof) : null;
}

function validProof(value: CoverageProof, now: number) {
  return validContext(value) && HASH.test(value.revision) && Number.isSafeInteger(now) &&
    Number.isSafeInteger(value.checkedAt) && Number.isSafeInteger(value.expiresAt) && value.checkedAt <= now &&
    value.expiresAt > now && value.expiresAt - value.checkedAt <= COVERAGE_LIFETIME_MS;
}

/** Immutable epoch binding: a later proof can renew only metadata requested within that epoch. */
export class CoverageLease {
  private proof: CoverageProof | null = null;
  reset() { this.proof = null; }
  set(proof: CoverageProof, now: number, expected?: CoverageContext): CoverageProofResult {
    if (!validProof(proof, now) || expected && !matches(proof, expected)) { this.proof = null; return "invalid"; }
    const previous = this.proof;
    if (previous && matches(previous, proof) && previous.revision === proof.revision && proof.checkedAt < previous.checkedAt) return "invalid";
    this.proof = Object.freeze({ ...proof });
    return previous && (!matches(previous, proof) || previous.revision !== proof.revision) ? "changed" : "accepted";
  }
  capture(context: CoverageContext, now: number): CoverageBinding | undefined {
    const proof = this.proof;
    return proof && proof.checkedAt <= now && proof.expiresAt > now && matches(proof, context)
      ? Object.freeze({ revision: proof.revision, scope: proof.scope, world: proof.world, assetsRevision: proof.assetsRevision }) : undefined;
  }
  expires(binding: CoverageBinding | undefined, context: CoverageContext, now: number) {
    const proof = this.proof;
    // set() already validated and copied this immutable proof. Avoid repeating hash
    // regex checks for every one of tens of thousands of resident catalog records.
    return proof && binding && proof.checkedAt <= now && proof.expiresAt > now && proof.revision === binding.revision && matches(proof, binding) && matches(proof, context)
      ? proof.expiresAt : 0;
  }
}
