import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMapCompilerLaunchPlan, launchMapCompiler } from '../../scripts/start-map-compiler.mjs';

const root = resolve('test-project-root');
const token = 'a'.repeat(64);
const base = { BLOCKCANVAS_MAP_COMPILER: '1', BLOCKCANVAS_MAP_COMPILER_TOKEN: token, BLOCKCANVAS_MAP_COMPILER_PORT: '3019' };
const dependencies = { isFile: () => true, executable: join(root, 'verified-node.exe') };

test('foreground plan uses the configured frozen runtime and keeps all existing budgets and ports', () => {
  const environment = { ...base, BLOCKCANVAS_MAP_RUNTIME_DIR: join(root, 'frozen renderer'), PORT: '3000',
    BLOCKCANVAS_MAP_CACHE_DIR: join(root, 'existing cache'), BLOCKCANVAS_MAP_PREBUILD_WORKERS: '1',
    BLOCKCANVAS_MAP_PREBUILD_MAX_CPU_MS: '250', BLOCKCANVAS_MAP_QOS_BYTES_PER_SECOND: '4194304',
    BLOCKCANVAS_MAP_SOURCE_PACKETS: '1', MINECRAFT_API_URL: 'http://localhost:25580' };
  const before = { ...environment }, plan = createMapCompilerLaunchPlan(root, environment, dependencies);
  assert.deepEqual(environment, before, 'the caller environment is never changed');
  for (const [key, value] of Object.entries(environment)) assert.equal(plan.options.env[key], value, key);
  assert.equal(plan.options.env.MC_SERVER_DIR, join(root, 'MC_SER', 'Server'));
  assert.equal(plan.executable, dependencies.executable);
  assert.deepEqual(plan.args, ['--experimental-transform-types', '--import',
    pathToFileURL(join(environment.BLOCKCANVAS_MAP_RUNTIME_DIR, 'scripts/native-map-register.mjs')).href,
    join(environment.BLOCKCANVAS_MAP_RUNTIME_DIR, 'scripts/native-map-compiler.mjs')]);
  assert.equal(plan.options.cwd, root); assert.equal(plan.options.stdio, 'inherit');
  assert.equal(plan.options.detached, false); assert.equal(plan.options.shell, false); assert.equal(plan.options.windowsHide, true);
  assert.ok(!plan.args.join(' ').includes(token), 'credentials stay out of command-line arguments');
});

test('relative frozen runtime and custom world root resolve independently without changing cache defaults', () => {
  const source = join(root, 'custom server');
  const plan = createMapCompilerLaunchPlan(root, { ...base, MC_SERVER_DIR: source, BLOCKCANVAS_MAP_RUNTIME_DIR: 'frozen renderer' }, dependencies);
  assert.equal(plan.options.env.MC_SERVER_DIR, source);
  assert.equal(plan.options.env.BLOCKCANVAS_MAP_CACHE_DIR, undefined);
  assert.equal(plan.options.env.BLOCKCANVAS_MAP_RUNTIME_DIR, 'frozen renderer');
  assert.equal(plan.args.at(-1), join(root, 'frozen renderer', 'scripts/native-map-compiler.mjs'));
  const defaultRuntime = createMapCompilerLaunchPlan(root, base, dependencies);
  assert.equal(defaultRuntime.args.at(-1), join(root, 'scripts/native-map-compiler.mjs'));
});

test('protected credential helper receives a copy and the project root without changing configured ports', () => {
  const environment = { BLOCKCANVAS_MAP_COMPILER: '1', BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE: 'protected/private.env', BLOCKCANVAS_MAP_COMPILER_PORT: '3019', PORT: '3000' };
  let reads = 0;
  const plan = createMapCompilerLaunchPlan(root, environment, { ...dependencies,
    loadCredential(env, configuredRoot) {
      reads++; assert.equal(configuredRoot, root); assert.equal(env.BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE, 'protected/private.env');
      env.BLOCKCANVAS_MAP_COMPILER_TOKEN = token;
    } });
  assert.equal(reads, 1); assert.equal(environment.BLOCKCANVAS_MAP_COMPILER_TOKEN, undefined);
  assert.equal(plan.options.env.BLOCKCANVAS_MAP_COMPILER_TOKEN, token);
  assert.equal(plan.options.env.BLOCKCANVAS_MAP_COMPILER_PORT, '3019'); assert.equal(plan.options.env.PORT, '3000');
});

test('disabled, incomplete and invalid plans fail before execution', () => {
  assert.throws(() => createMapCompilerLaunchPlan(root, { ...base, BLOCKCANVAS_MAP_COMPILER: '0' }, dependencies), /disabled/);
  assert.throws(() => createMapCompilerLaunchPlan(root, { ...base, BLOCKCANVAS_MAP_COMPILER_PORT: '80' }, dependencies), /port/);
  assert.throws(() => createMapCompilerLaunchPlan(root, { ...base, MC_SERVER_DIR: 'relative/server' }, dependencies), /absolute/);
  let credentialsRead = false;
  assert.throws(() => createMapCompilerLaunchPlan(root, base, { ...dependencies,
    isFile: file => !file.endsWith('native-map-zone-worker.mjs'), loadCredential() { credentialsRead = true; } }), /incomplete/);
  assert.equal(credentialsRead, false);
  assert.throws(() => createMapCompilerLaunchPlan(root, { BLOCKCANVAS_MAP_COMPILER: '1' }, dependencies), /credential missing/);
});

test('Dynmap and the explicit native shutdown switch prevent even credential and runtime reads', () => {
  for (const flags of [{ MAP_PROVIDER: 'dynmap' }, { BLOCKCANVAS_NATIVE_MAP_ENABLED: '0' }]) {
    const environment = { ...base, ...flags };
    assert.throws(() => createMapCompilerLaunchPlan(root, environment, {
      isFile() { assert.fail('retired runtime must not be inspected'); },
      loadCredential() { assert.fail('retired credentials must not be read'); },
    }), /disabled/);
    assert.equal(environment.BLOCKCANVAS_MAP_COMPILER_PORT, '3019');
  }
});

test('explicit launch spawns only its foreground child and cleans up signal forwarding', () => {
  const plan = createMapCompilerLaunchPlan(root, base, dependencies), control = new EventEmitter();
  const signals = [], child = Object.assign(new EventEmitter(), { killed: false, kill(signal) { signals.push(signal); this.killed = true; } });
  let launches = 0;
  const actual = launchMapCompiler(plan, { control,
    spawn(executable, args, options) {
      launches++; assert.equal(executable, plan.executable); assert.deepEqual(args, plan.args); assert.deepEqual(options, plan.options); return child;
    } });
  assert.equal(actual, child); assert.equal(launches, 1);
  control.emit('SIGINT'); control.emit('SIGINT'); assert.deepEqual(signals, ['SIGINT']);
  child.emit('close', 0, null);
  assert.equal(control.exitCode, 0); assert.equal(control.listenerCount('SIGINT'), 0); assert.equal(control.listenerCount('SIGTERM'), 0);
});

test('launch errors and exits do not respawn, hide credentials, and preserve failure status', () => {
  const plan = createMapCompilerLaunchPlan(root, base, dependencies), control = new EventEmitter(), child = new EventEmitter(), messages = [];
  let launches = 0;
  launchMapCompiler(plan, { control, spawn() { launches++; return child; }, reportError: message => messages.push(message) });
  child.emit('error', new Error(`Access denied ${token}`)); child.emit('close', null, null);
  assert.equal(launches, 1); assert.equal(control.exitCode, 1); assert.equal(messages.length, 1); assert.ok(!messages[0].includes(token));
  assert.equal(control.listenerCount('SIGINT'), 0);
  const exited = new EventEmitter(), second = new EventEmitter();
  launchMapCompiler(plan, { control: second, spawn: () => exited }); exited.emit('close', 7, null); assert.equal(second.exitCode, 7);
});
