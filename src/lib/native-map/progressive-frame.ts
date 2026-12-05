import { cameraBasis, type View3D } from "./client-3d";

export type CapturedMapChunk = {
  key: string; x: number; z: number; minY: number; maxY: number;
  revision: string; pageRevision: string; count: number;
};

/** Pixel results survive GPU eviction without simplifying block geometry or UVs. */
export class ProgressiveMapFrame {
  readonly opaque = new Map<string, CapturedMapChunk>();
  private pages = new Map<string, Set<string>>();
  private required: ReadonlyMap<string, unknown> = new Map();
  private alpha: CapturedMapChunk[] = [];
  private alphaCursor = 0;
  private ready = 0;
  phase: "opaque" | "transparent" | "complete" = "opaque";

  reset() {
    this.opaque.clear(); this.pages.clear(); this.required = new Map();
    this.alpha = []; this.alphaCursor = 0; this.ready = 0; this.phase = "opaque";
  }

  targets(required: ReadonlyMap<string, unknown>) {
    if (this.required === required) return;
    this.required = required;
    this.ready = 0;
    for (const key of required.keys()) if (this.opaque.has(key)) this.ready++;
    // New discovery after an alpha pass requires resolving the opaque image again.
    // Existing opaque depths/materials remain valid in this source/camera epoch.
    if (this.phase !== "opaque" && this.ready !== required.size) {
      this.phase = "opaque"; this.alpha = []; this.alphaCursor = 0;
    }
  }

  captured(key: string, revision?: string) {
    const item = this.opaque.get(key);
    return !!item && (revision === undefined || item.revision === revision);
  }

  /** Returns false for a changed immutable member; caller must clear the image epoch. */
  accept(chunk: CapturedMapChunk) {
    const old = this.opaque.get(chunk.key);
    if (old && (old.revision !== chunk.revision || old.count !== chunk.count || old.minY !== chunk.minY || old.maxY !== chunk.maxY || old.x !== chunk.x || old.z !== chunk.z)) return false;
    this.opaque.set(chunk.key, Object.freeze({ ...chunk }));
    if (!old && this.required.has(chunk.key)) this.ready++;
    let members = this.pages.get(chunk.pageRevision);
    if (!members) { members = new Set(); this.pages.set(chunk.pageRevision, members); }
    members.add(chunk.key);
    return true;
  }

  pageCaptured(revision: string, keys: readonly string[]) {
    const members = this.pages.get(revision);
    return !!members && keys.every(key => members.has(key));
  }

  get capturedCount() { return this.ready; }

  /** Seal only after membership discovery and every required opaque/depth batch complete. */
  seal(view: View3D, discoveryComplete: boolean) {
    if (this.phase !== "opaque" || !discoveryComplete || this.capturedCount !== this.required.size) return false;
    const back = cameraBasis(view).back;
    const depth = (chunk: CapturedMapChunk) => (chunk.x * 16 + 8 - view.x) * back[0] +
      ((chunk.minY + chunk.maxY) / 2 - view.y) * back[1] + (chunk.z * 16 + 8 - view.z) * back[2];
    // Match the original renderer: stable depth sorting starts with nearest XZ order.
    const near = (chunk: CapturedMapChunk) => (chunk.x * 16 + 8 - view.x) ** 2 + (chunk.z * 16 + 8 - view.z) ** 2;
    this.alpha = [...this.required.keys()].map(key => this.opaque.get(key)!).filter(chunk => chunk.count > 0)
      .sort((a, b) => near(a) - near(b)).sort((a, b) => depth(a) - depth(b));
    this.alphaCursor = 0;
    this.phase = this.alpha.length ? "transparent" : "complete";
    return true;
  }

  /** A strict prefix is essential: transparent fragments may not overtake missing pages. */
  transparentBatch(available: (chunk: CapturedMapChunk) => boolean, maxIndices: number) {
    const result: CapturedMapChunk[] = [];
    let count = 0;
    for (let index = this.alphaCursor; this.phase === "transparent" && index < this.alpha.length; index++) {
      const chunk = this.alpha[index];
      if (count + chunk.count > maxIndices || !available(chunk)) break;
      result.push(chunk); count += chunk.count;
    }
    return result;
  }

  committedTransparent(chunks: readonly CapturedMapChunk[]) {
    if (this.phase !== "transparent" || chunks.some((chunk, index) => this.alpha[this.alphaCursor + index] !== chunk))
      throw new Error("Out-of-order progressive transparency");
    this.alphaCursor += chunks.length;
    if (this.alphaCursor === this.alpha.length) this.phase = "complete";
  }

  /** Restrict active downloads to the next small ordered working set. */
  nextTransparent(limit = 64) { return this.alpha.slice(this.alphaCursor, this.alphaCursor + limit); }
  get transparentDone() { return this.alphaCursor; }
  get transparentTotal() { return this.alpha.length; }
  get total() { return this.required.size; }
}
