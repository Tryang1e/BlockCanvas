/**
 * Which textures the tile map renderer drops first when it is over its texture budget (renderer.ts evict):
 * textures seen this frame last, and the rest by weight, the largest first, where the weight is the
 * texture's size times its age in frames since it was last seen (plus one, so of two equally old textures
 * the larger goes first).
 *
 * Plain least-recently-seen order dropped a far view's textures first after any look around up close: they
 * were the oldest by then, yet each is small (a merged unit ~0.1 MiB, a 1920x1080 screen of them ~25 MiB)
 * and every one is wanted again on the way back out, while close-up textures are megabytes each (a band-8
 * tile ~5.6 MiB) and only one place's worth is ever on screen. Measured on plotworld at 1920x1080 before
 * this order: 49 looks around at scale 16 dropped all 261 units of the far view, which drew again from 0/261.
 *
 * Weight alone would drop what is on screen now before small textures off it (a visible tile's previous
 * band, drawn until its new bake lands, outweighs one seen a frame or two ago): seen-this-frame goes last.
 */
export function evictionWeight(age: number, bytes: number): number {
  return (Math.max(0, age) + 1) * Math.max(0, bytes);
}

/** A texture the renderer may drop: frames since it was last seen (0: this frame) and its size. */
export type EvictionCandidate = { age: number; bytes: number };

/** Sort comparator for the drop order (Array.prototype.sort): first to drop first. */
export function evictionOrder(a: EvictionCandidate, b: EvictionCandidate): number {
  return Number(a.age <= 0) - Number(b.age <= 0) || evictionWeight(b.age, b.bytes) - evictionWeight(a.age, a.bytes);
}
