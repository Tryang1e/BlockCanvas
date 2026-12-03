import test from "node:test";
import assert from "node:assert/strict";
import { OrbitMomentum } from "../../src/lib/native-map/orbit.ts";

const near = (actual: number, expected: number, tolerance = 1e-9) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
function moving() {
  const orbit = new OrbitMomentum();
  orbit.begin(100);
  orbit.record({ yaw: 45, pitch: 50 }, { yaw: 37, pitch: 53 }, 120); // 20px right, 10px down in 20ms.
  return orbit;
}

test("a recent drag release continues in pointer-delta units and decays to rest", () => {
  const orbit = moving();
  assert.equal(orbit.release(130, false), true); assert.equal(orbit.active, true);
  const first = orbit.step(146, 53);
  near(first.dx, .45 * 360 * (1 - Math.exp(-16 / 360)));
  near(first.dy, .225 * 360 * (1 - Math.exp(-16 / 360)));
  assert.ok(first.dx > 0 && first.dy > 0 && first.active);
  let now = 146, pitch = 53 + first.dy * .3, distance = first.dx;
  for (let frame = 0; frame < 400 && orbit.active; frame++) {
    now += 16;
    const movement = orbit.step(now, pitch);
    distance += movement.dx; pitch = Math.min(90, Math.max(30, pitch + movement.dy * .3));
  }
  assert.ok(distance > first.dx); assert.equal(orbit.active, false);
  assert.deepEqual(orbit.step(now + 16, pitch), { dx: 0, dy: 0, active: false });
});

test("paused, tiny and reduced-motion drags do not start momentum", () => {
  const paused = moving(); assert.equal(paused.release(181, false), false);
  const reduced = moving(); assert.equal(reduced.release(120, true), false);
  const tiny = new OrbitMomentum(); tiny.begin(0);
  tiny.record({ yaw: 45, pitch: 55 }, { yaw: 44.99, pitch: 55 }, 20);
  assert.equal(tiny.release(20, false), false);
  const stalled = moving();
  stalled.record({ yaw: 37, pitch: 53 }, { yaw: 29, pitch: 56 }, 181);
  assert.equal(stalled.release(181, false), false, "a gap longer than 60ms clears the velocity estimate");
});

test("cancelling or starting another drag clears all previous momentum", () => {
  const orbit = moving(); orbit.release(120, false); orbit.stop();
  assert.equal(orbit.active, false); assert.equal(orbit.release(121, false), false);
  assert.deepEqual(orbit.step(140, 53), { dx: 0, dy: 0, active: false });
  const next = moving(); next.release(120, false); next.begin(140);
  assert.equal(next.active, false); assert.equal(next.release(140, false), false);
});

test("yaw crossing zero uses the shortest angle and this camera's reversed yaw convention", () => {
  for (const [from, to, sign] of [[359, 1, -1], [1, 359, 1]] as const) {
    const orbit = new OrbitMomentum(); orbit.begin(0);
    orbit.record({ yaw: from, pitch: 50 }, { yaw: to, pitch: 50 }, 10);
    assert.equal(orbit.release(10, false), true);
    const motion = orbit.step(26, 50);
    near(motion.dx, sign * .225 * 360 * (1 - Math.exp(-16 / 360)));
    assert.equal(motion.dy, 0);
  }
});

test("pitch limits stop only the outward component and do not create a rebound", () => {
  for (const [before, after, boundary] of [[31, 30, 30], [89, 90, 90]] as const) {
    const orbit = new OrbitMomentum(); orbit.begin(0);
    orbit.record({ yaw: 45, pitch: before }, { yaw: 41, pitch: after }, 10);
    assert.equal(orbit.release(10, false), true);
    const motion = orbit.step(26, boundary);
    assert.equal(motion.dy, 0); assert.ok(motion.dx > 0 && motion.active);
  }
  const vertical = new OrbitMomentum(); vertical.begin(0);
  vertical.record({ yaw: 45, pitch: 87 }, { yaw: 45, pitch: 89 }, 10);
  vertical.release(10, false);
  const crossing = vertical.step(74, 89);
  assert.ok(crossing.dy > 0); assert.equal(crossing.active, false);
  assert.deepEqual(vertical.step(90, 90), { dx: 0, dy: 0, active: false });
});

test("long frame pauses discard stale travel while normal motion stays bounded to 64ms at 6px/ms", () => {
  function fast() {
    const orbit = new OrbitMomentum(); orbit.begin(0);
    orbit.record({ yaw: 45, pitch: 50 }, { yaw: 5, pitch: 50 }, 1);
    orbit.release(1, false); return orbit;
  }
  const short = fast().step(65, 50), paused = fast().step(10_001, 50);
  near(short.dx, 6 * 360 * (1 - Math.exp(-64 / 360)));
  assert.deepEqual(paused, { dx: 0, dy: 0, active: false });
  assert.ok(paused.dx < 6 * 64); assert.equal(paused.dy, 0);
});

test("slow rendering does not keep orbit active beyond its wall-clock decay", () => {
  for (const interval of [16, 64, 125, 250, 1000]) {
    const orbit = new OrbitMomentum(); orbit.begin(0);
    orbit.record({ yaw: 45, pitch: 50 }, { yaw: 5, pitch: 50 }, 1);
    assert.equal(orbit.release(1, false), true);
    let elapsed = 0;
    while (orbit.active && elapsed < 4000) {
      elapsed += interval;
      const motion = orbit.step(1 + elapsed, 50);
      assert.ok(motion.dx >= 0 && motion.dx <= 6 * 64);
    }
    assert.equal(orbit.active, false, `${interval}ms frames must stop inertia without waiting for a frame count`);
    assert.ok(elapsed <= 2200 + interval, `${interval}ms frames continued for ${elapsed}ms`);
  }
});

test("a delayed frame integrates only recent travel at the wall-clock-decayed speed", () => {
  const orbit = moving(); orbit.release(130, false);
  const delayed = orbit.step(1130, 53);
  const skippedDecay = Math.exp(-(1000 - 64) / 360);
  const travel = 360 * (1 - Math.exp(-64 / 360));
  near(delayed.dx, .45 * skippedDecay * travel);
  near(delayed.dy, .225 * skippedDecay * travel);
  assert.equal(delayed.active, true);
  assert.deepEqual(orbit.step(2130, 53), { dx: 0, dy: 0, active: false });
});

test("integrated decay is consistent across frame rates", () => {
  function travel(interval: number) {
    const orbit = moving(); orbit.release(120, false);
    let dx = 0, dy = 0;
    for (let elapsed = interval; elapsed <= 320; elapsed += interval) {
      const motion = orbit.step(120 + elapsed, 53 + dy * .3);
      dx += motion.dx; dy += motion.dy;
    }
    return { dx, dy };
  }
  const slow = travel(64), fast = travel(16), veryFast = travel(8);
  near(slow.dx, fast.dx); near(slow.dy, fast.dy); near(fast.dx, veryFast.dx); near(fast.dy, veryFast.dy);
});

test("invalid samples and backwards time cannot inject a camera jump", () => {
  const invalid = moving(); invalid.record({ yaw: 37, pitch: 53 }, { yaw: Number.NaN, pitch: 53 }, 130);
  assert.equal(invalid.release(130, false), false);
  const orbit = moving(); orbit.release(130, false);
  assert.deepEqual(orbit.step(120, 53), { dx: 0, dy: 0, active: true });
  near(orbit.step(146, 53).dx, .45 * 360 * (1 - Math.exp(-16 / 360)));
  assert.deepEqual(orbit.step(Number.NaN, 53), { dx: 0, dy: 0, active: false });
});
