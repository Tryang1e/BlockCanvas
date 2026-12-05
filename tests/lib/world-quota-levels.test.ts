import test from "node:test";
import assert from "node:assert/strict";
import { roleQuotaBytes, clampUserLevel, levelQuotaBytes, userLevelQuotaLadder, profileQuotaBytes, getMaxWorlds } from "../../src/lib/worldQuota.ts";
const GB = 1024 ** 3;

test("역할 용량: user 1 · lite 10 · creator/pro 20 · official 50GB · 운영진 무제한", () => {
  assert.deepEqual(["user", "lite", "creator", "pro", "official"].map(roleQuotaBytes), [1, 10, 20, 20, 50].map((n) => n * GB));
  assert.equal(roleQuotaBytes("manager"), Infinity);
  assert.equal(roleQuotaBytes("admin"), Infinity);
  assert.equal(roleQuotaBytes("weird"), 1 * GB);
  assert.equal(roleQuotaBytes(null), 1 * GB);
});
test("레벨은 1~4 정수로 자른다", () => {
  assert.deepEqual([0, 5, NaN, null, undefined, 2.7, -3, Infinity].map(clampUserLevel), [1, 4, 1, 1, 1, 2, 1, 1]);
});
test("레벨 용량 1·3·5·10GB, 범위 밖은 자른 값", () => {
  assert.deepEqual([1, 2, 3, 4, 0, 9].map(levelQuotaBytes), [1, 3, 5, 10, 1, 10].map((n) => n * GB));
  assert.deepEqual(userLevelQuotaLadder(), [1, 3, 5, 10].map((n, i) => ({ level: i + 1, quotaBytes: n * GB })));
});
test("프로필 용량 = max(역할, 레벨)", () => {
  assert.equal(profileQuotaBytes({ role: "user", user_level: 3 }), 5 * GB);
  assert.equal(profileQuotaBytes({ role: "lite", user_level: 3 }), 10 * GB);
  assert.equal(profileQuotaBytes({ role: "lite", user_level: 4 }), 10 * GB);
  assert.equal(profileQuotaBytes({ role: "creator", user_level: 4 }), 20 * GB);
  assert.equal(profileQuotaBytes({ role: "admin", user_level: 1 }), Infinity);
});
test("구독이 끝나 user 로 강등돼도 산 레벨 용량이 남는다", () => {
  // 만료 스윕은 role 만 lite→user 로 바꾼다
  assert.equal(profileQuotaBytes({ role: "user", user_level: 3 }), 5 * GB);
  assert.equal(profileQuotaBytes({ role: "user", user_level: 1 }), 1 * GB);
});
test("월드 개수 한도는 레벨과 무관하게 그대로", () => {
  assert.deepEqual(["user", "lite", "creator"].map(getMaxWorlds), [7, 14, 14]);
});
