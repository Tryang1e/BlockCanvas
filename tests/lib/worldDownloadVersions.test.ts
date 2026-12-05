import assert from "node:assert/strict";
import {it} from "node:test";
import {WORLD_DOWNLOAD_VERSIONS, isWorldDownloadVersion} from "../../src/lib/worldDownloadVersions.ts";

it("허용된 네 가지 버전만 다운로드 대상으로 인정한다", () => {
  assert.deepEqual(WORLD_DOWNLOAD_VERSIONS, ["1.21.11", "26.1", "26.2", "26.3"]);
  for (const version of WORLD_DOWNLOAD_VERSIONS) assert.equal(isWorldDownloadVersion(version), true);
  for (const value of [null, "1.20.6", "26.4", "26.3;shutdown", {}, 26.3]) {
    assert.equal(isWorldDownloadVersion(value), false);
  }
});
