import type { BuiltZonePage } from "./zone-worker-runtime";

type PageUsage = { page: BuiltZonePage; references: number; identityReferences: number };

/** Incremental union of immutable files retained by zone manifests.
 * A geometry revision may be shared by worlds or old/new storage contracts.
 * Raw bytes count once only while at least one manifest still requires them.
 * This stores descriptors/counts only, never page bodies or another disk cache.
 */
export class ZonePageIndex {
  private readonly pages = new Map<string, PageUsage>();
  private storedBytes = 0;

  get bytes() { return this.storedBytes; }
  get size() { return this.pages.size; }
  get(revision: string) { return this.pages.get(revision); }
  has(revision: string) { return this.pages.has(revision); }

  add(pages: readonly BuiltZonePage[]) {
    for (const page of pages) {
      let usage = this.pages.get(page.revision);
      if (!usage) {
        usage = { page, references: 0, identityReferences: 0 };
        this.pages.set(page.revision, usage);
        this.storedBytes += page.gzip.bytes + page.br.bytes;
      }
      usage.references++;
      if (page.storage !== "compressed" && usage.identityReferences++ === 0) this.storedBytes += page.identity.bytes;
    }
  }

  remove(pages: readonly BuiltZonePage[]) {
    for (const page of pages) {
      const usage = this.pages.get(page.revision);
      if (!usage) throw new Error("Unindexed zone page");
      if (page.storage !== "compressed" && --usage.identityReferences === 0) this.storedBytes -= page.identity.bytes;
      if (--usage.references === 0) {
        this.pages.delete(page.revision);
        this.storedBytes -= page.gzip.bytes + page.br.bytes;
      }
    }
  }

  clear() { this.pages.clear(); this.storedBytes = 0; }
}
