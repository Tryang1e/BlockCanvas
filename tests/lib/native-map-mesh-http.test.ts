import test from "node:test";
import assert from "node:assert/strict";
import { selectMeshEncoding, meshETag, matchesMeshETag } from "../../src/lib/native-map/mesh-http.ts";

test("mesh representation negotiation honors quality, wildcard and forbidden identity", () => {
  assert.equal(selectMeshEncoding(null), "identity");
  assert.equal(selectMeshEncoding("gzip, deflate, br, zstd"), "br");
  assert.equal(selectMeshEncoding("br;q=0, gzip"), "gzip");
  assert.equal(selectMeshEncoding("br;q=0.2,gzip;q=0.8,identity;q=0"), "gzip");
  assert.equal(selectMeshEncoding("*;q=1,br;q=0"), "gzip");
  assert.equal(selectMeshEncoding("*;q=0"), null);
  assert.equal(selectMeshEncoding("br;q=bogus,identity;q=0"), null);
  assert.equal(selectMeshEncoding("br;q=0,gzip;q=0,identity;q=0"), null);
});

test("weak geometry identity survives encoding changes while changed assets or revisions cannot match", () => {
  const tag = meshETag("assets", "terrain");
  assert.equal(tag, 'W/"assets:terrain"');
  assert.equal(matchesMeshETag(tag, "assets", "terrain"), true);
  assert.equal(matchesMeshETag('"assets:terrain"', "assets", "terrain"), true);
  assert.equal(matchesMeshETag(`"other", ${tag}`, "assets", "terrain"), true);
  assert.equal(matchesMeshETag(tag, "assets-v2", "terrain"), false);
  assert.equal(matchesMeshETag(tag, "assets", "terrain-v2"), false);
  assert.equal(matchesMeshETag("*", "assets", "terrain"), false);
  assert.equal(matchesMeshETag("x".repeat(1025), "assets", "terrain"), false);
});
