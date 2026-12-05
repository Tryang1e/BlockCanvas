type Orientation = { yaw: number; pitch: number };
type Motion = { dx: number; dy: number; active: boolean };

const SAMPLE_WEIGHT = 0.45;
const RECENT_SAMPLE_MS = 60;
const DECAY_MS = 360;
const MAX_FRAME_MS = 64;
const START_SPEED = 0.05;
const STOP_SPEED = 0.015;
const MAX_SPEED = 6;
const YAW_PER_PIXEL = -0.4;
const PITCH_PER_PIXEL = 0.3;
const MIN_PITCH = 30;
const MAX_PITCH = 90;

/** Drag velocity is measured in CSS pixels/ms; step returns CSS pixel deltas for the orbit handler. */
export class OrbitMomentum {
  private velocityX = 0;
  private velocityY = 0;
  private sampledAt = Number.NEGATIVE_INFINITY;
  private frameAt = 0;
  private running = false;

  get active(): boolean { return this.running; }

  begin(now: number): void {
    this.stop();
    if (Number.isFinite(now)) this.sampledAt = now;
  }

  record(before: Orientation, after: Orientation, now: number): void {
    if (![before.yaw, before.pitch, after.yaw, after.pitch, now].every(Number.isFinite)) { this.stop(); return; }
    const elapsed = now - this.sampledAt;
    if (elapsed < 0) return;
    if (elapsed > RECENT_SAMPLE_MS) {
      this.velocityX = 0;
      this.velocityY = 0;
    } else if (elapsed > 0) {
      const yawDifference = ((after.yaw - before.yaw + 180) % 360 + 360) % 360 - 180;
      const sampleX = yawDifference / YAW_PER_PIXEL / elapsed;
      const sampleY = (after.pitch - before.pitch) / PITCH_PER_PIXEL / elapsed;
      this.velocityX += SAMPLE_WEIGHT * (sampleX - this.velocityX);
      this.velocityY += SAMPLE_WEIGHT * (sampleY - this.velocityY);
    }
    this.sampledAt = now;
  }

  release(now: number, reducedMotion: boolean): boolean {
    const speed = Math.hypot(this.velocityX, this.velocityY), age = now - this.sampledAt;
    if (reducedMotion || !Number.isFinite(now) || age < 0 || age > RECENT_SAMPLE_MS || !Number.isFinite(speed) || speed < START_SPEED) {
      this.stop(); return false;
    }
    const scale = Math.min(1, MAX_SPEED / speed);
    this.velocityX *= scale;
    this.velocityY *= scale;
    this.frameAt = now;
    this.running = true;
    return true;
  }

  step(now: number, pitch: number): Motion {
    if (!this.running) return { dx: 0, dy: 0, active: false };
    if (!Number.isFinite(now) || !Number.isFinite(pitch)) { this.stop(); return { dx: 0, dy: 0, active: false }; }
    const elapsed = Math.max(0, now - this.frameAt);
    this.frameAt = Math.max(this.frameAt, now);
    if ((pitch <= MIN_PITCH && this.velocityY < 0) || (pitch >= MAX_PITCH && this.velocityY > 0)) this.velocityY = 0;
    // A delayed frame must not prolong inertia (and block progressive loading)
    // for seconds of extra wall time. Discard old, unseen travel, then integrate
    // only the latest bounded frame using its already-decayed velocity.
    const frameElapsed = Math.min(MAX_FRAME_MS, elapsed);
    const skippedDecay = Math.exp(-(elapsed - frameElapsed) / DECAY_MS);
    this.velocityX *= skippedDecay;
    this.velocityY *= skippedDecay;
    if (Math.hypot(this.velocityX, this.velocityY) < STOP_SPEED) {
      this.stop(); return { dx: 0, dy: 0, active: false };
    }
    const decay = Math.exp(-frameElapsed / DECAY_MS);
    const travel = DECAY_MS * (1 - decay);
    const dx = this.velocityX * travel, dy = this.velocityY * travel;
    this.velocityX *= decay;
    this.velocityY *= decay;
    // The consumer clamps this frame's angle. Remove outward momentum immediately at that limit.
    const nextPitch = pitch + dy * PITCH_PER_PIXEL;
    if ((nextPitch <= MIN_PITCH && this.velocityY < 0) || (nextPitch >= MAX_PITCH && this.velocityY > 0)) this.velocityY = 0;
    if (Math.hypot(this.velocityX, this.velocityY) < STOP_SPEED) this.stop();
    return { dx, dy, active: this.running };
  }

  stop(): void {
    this.running = false;
    this.velocityX = 0;
    this.velocityY = 0;
    this.sampledAt = Number.NEGATIVE_INFINITY;
  }
}
