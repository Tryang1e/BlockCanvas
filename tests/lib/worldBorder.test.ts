import test from "node:test";
import assert from "node:assert/strict";
import {
  WORLD_BORDER_CENTER_MAX,
  WORLD_BORDER_MAX,
  WORLD_BORDER_MIN,
  validateWorldBorder,
  validateWorldBorderCenter,
} from "../../src/lib/worldBorder.ts";

test("월드보더는 허용 범위의 정수만 받는다", () => {
  assert.deepEqual(validateWorldBorder(WORLD_BORDER_MIN), { ok: true, size: WORLD_BORDER_MIN });
  assert.deepEqual(validateWorldBorder(String(WORLD_BORDER_MAX)), { ok: true, size: WORLD_BORDER_MAX });
  assert.equal(validateWorldBorder(WORLD_BORDER_MIN - 1).ok, false);
  assert.equal(validateWorldBorder(WORLD_BORDER_MAX + 1).ok, false);
  assert.equal(validateWorldBorder(3000.5).ok, false);
  assert.equal(validateWorldBorder("").ok, false);
});

test("월드보더 중심은 유한한 X/Z만 받고 소수점 둘째 자리로 정규화한다", () => {
  assert.deepEqual(validateWorldBorderCenter("12.345", -98.765), { ok: true, x: 12.35, z: -98.76 });
  assert.deepEqual(validateWorldBorderCenter(-0, "-0"), { ok: true, x: 0, z: 0 });
  assert.deepEqual(validateWorldBorderCenter(WORLD_BORDER_CENTER_MAX, -WORLD_BORDER_CENTER_MAX), {
    ok: true,
    x: WORLD_BORDER_CENTER_MAX,
    z: -WORLD_BORDER_CENTER_MAX,
  });
  assert.equal(validateWorldBorderCenter(WORLD_BORDER_CENTER_MAX + 1, 0).ok, false);
  assert.equal(validateWorldBorderCenter(Number.POSITIVE_INFINITY, 0).ok, false);
  assert.equal(validateWorldBorderCenter("", 0).ok, false);
});
