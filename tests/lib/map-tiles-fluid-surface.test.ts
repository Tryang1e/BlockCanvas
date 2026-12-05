import test from "node:test";
import assert from "node:assert/strict";
import { cornerY, fluidAmount, fluidCorners, fluidHeight, FULL } from "../../src/lib/map-tiles/client/fluid-surface.ts";

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("fluid amounts and heights follow the game's fluid states", () => {
  assert.equal(fluidAmount("minecraft:water[level=0]"), 8, "a source");
  assert.equal(fluidAmount("minecraft:water[level=1]"), 7);
  assert.equal(fluidAmount("minecraft:lava[level=7]"), 1);
  assert.equal(fluidAmount("minecraft:water[level=8]"), 8, "falling water");
  assert.equal(fluidAmount("minecraft:water[level=15]"), 8);
  assert.equal(fluidAmount("minecraft:bubble_column[drag=true]"), 8, "a bubble column is source water");
  assert.equal(fluidAmount("minecraft:stone"), 0);
  assert.ok(near(fluidHeight(8), 8 / 9) && near(fluidHeight(3), 3 / 9));
  assert.equal(fluidHeight(FULL), 1, "the same fluid above fills the cell");
  assert.equal(fluidHeight(0), -1, "anything else is not this fluid");
});

/** Heights around a cell: index (dz + 1) * 3 + (dx + 1); unlisted neighbours are not this fluid. */
function around(cells: Record<string, number>) {
  const out = new Float64Array(9).fill(-1);
  for (const [key, h] of Object.entries(cells)) { const [dx, dz] = key.split(",").map(Number); out[(dz + 1) * 3 + dx + 1] = h; }
  return out;
}
const corners = (h: number, cells: Record<string, number>) => { const out = new Float64Array(4); fluidCorners(h, around(cells), out); return Array.from(out); };

test("a lone cell keeps its own height at every corner; still water stays flat", () => {
  assert.ok(corners(8 / 9, {}).every(c => near(c, 8 / 9)));
  const pond = Object.fromEntries([-1, 0, 1].flatMap(dz => [-1, 0, 1].map(dx => [`${dx},${dz}`, 8 / 9])));
  assert.ok(corners(8 / 9, pond).every(c => near(c, 8 / 9)));
});

test("corners average like the game: heights from 0.8 weigh 10, lower ones 1, and a full neighbour lifts the corner", () => {
  // Flowing water (amount 3) east of a source: the east corners lean to the source.
  const [nw, ne, sw, se] = corners(3 / 9, { "1,0": 8 / 9 });
  assert.ok(near(nw, 3 / 9) && near(sw, 3 / 9), "the west corners see only this cell");
  assert.ok(near(ne, (3 / 9 + 8 / 9 * 10) / 11) && near(se, ne));
  // The diagonal counts only when a side neighbour is this fluid.
  assert.ok(near(corners(3 / 9, { "1,1": 8 / 9 })[3], 3 / 9), "a diagonal alone does not count");
  assert.ok(near(corners(3 / 9, { "0,1": 2 / 9, "1,1": 8 / 9 })[3], (3 / 9 + 2 / 9 + 8 / 9 * 10) / 12));
  // The same fluid above a side neighbour (a waterfall beside the pool) lifts the shared corners to the full block.
  const lifted = corners(8 / 9, { "0,-1": 1 });
  assert.deepEqual([lifted[0], lifted[1]], [1, 1]);
  assert.ok(near(lifted[2], 8 / 9));
  assert.equal(corners(8 / 9, { "1,0": 8 / 9, "1,1": 1 })[3], 1, "so does a full diagonal next to the fluid");
});

test("neighbouring cells agree on their shared corners, so a step in level leaves no gap", () => {
  // Two cells, a (level 2) west of b (level 5), with more water north of both: compare the shared edge.
  const a = 6 / 9, b = 3 / 9, northA = 7 / 9, northB = 4 / 9;
  const ofA = corners(a, { "1,0": b, "0,-1": northA, "1,-1": northB });
  const ofB = corners(b, { "-1,0": a, "0,-1": northB, "-1,-1": northA });
  assert.ok(near(ofA[1], ofB[0]), "north end of the shared edge");
  assert.ok(near(ofA[3], ofB[2]), "south end of the shared edge");
});

test("game heights map onto our models: a source surface stays at 14/16 and a full corner reaches the top", () => {
  assert.equal(cornerY(8 / 9), 14 / 16);
  assert.equal(cornerY(1), 1);
  assert.ok(cornerY(1 / 9) > 0 && cornerY(1 / 9) < 2 / 16);
});
