import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage, RequestOptions, request } from "node:http";
import { serialize } from "node:v8";
import { createMapCompilerClient, isMapCompilerError } from "../../src/lib/native-map/compiler-client.ts";
import { compilerConfiguration } from "../../src/lib/native-map/compiler-protocol.ts";

const token = "a".repeat(64);
const environment = () => ({ BLOCKCANVAS_MAP_COMPILER_TOKEN: token });
type PendingRequest = { options: RequestOptions; bytes: Buffer; req: ClientRequest; respond: (value: unknown, status?: number, headers?: Record<string, string | number>, body?: Buffer) => IncomingMessage };
function fakeTransport(handle: (pending: PendingRequest) => void) {
  let requests = 0, destroyed = 0;
  const send = ((options: RequestOptions, callback: (res: IncomingMessage) => void) => {
    requests++;
    const req = Object.assign(new EventEmitter(), {
      destroy() { destroyed++; return req; },
      end(bytes: Buffer) {
        queueMicrotask(() => handle({ options, bytes, req: req as unknown as ClientRequest,
          respond(value, status = 200, headers = {}, body = serialize(value)) {
            let stopped = false;
            const res = Object.assign(new EventEmitter(), { statusCode: status,
              headers: { "content-type": "application/vnd.blockcanvas.compiler", "content-length": String(body.length), ...headers },
              destroy() { stopped = true; return res; } });
            callback(res as unknown as IncomingMessage);
            if (!stopped) { res.emit("data", body); res.emit("end"); }
            return res as unknown as IncomingMessage;
          } }));
        return req;
      },
    });
    return req;
  }) as typeof request;
  return { send, get requests() { return requests; }, get destroyed() { return destroyed; } };
}

test("compiler configuration rejects invalid ports and missing/weak authentication", () => {
  assert.throws(() => compilerConfiguration({}));
  assert.throws(() => compilerConfiguration({ BLOCKCANVAS_MAP_COMPILER_TOKEN: token, BLOCKCANVAS_MAP_COMPILER_PORT: "80" }));
  assert.deepEqual(compilerConfiguration(environment()), { port: 3019, token });
});
test("compiler transport preserves compressed binary over authenticated loopback", async () => {
  const transport = fakeTransport(({ options, bytes, respond }) => {
    assert.equal(options.hostname, "127.0.0.1"); assert.equal(options.port, 3019); assert.equal(options.path, "/rpc");
    assert.equal((options.headers as Record<string, string>).Authorization, `Bearer ${token}`);
    assert.equal(JSON.parse(bytes.toString()).command, "mesh");
    respond({ status: "ready", bytes: Buffer.from([0, 128, 255]) });
  });
  const call = createMapCompilerClient({ env: environment, request: transport.send });
  const result = await call("mesh", { file: "unused", x: 0, z: 0, options: {} });
  assert.equal(result.status, "ready"); if (result.status === "ready") { assert.ok(Buffer.isBuffer(result.bytes)); assert.deepEqual([...result.bytes], [0, 128, 255]); }
  assert.equal(transport.requests, 1);
});

test("missing and invalid configuration fail before transport with safe diagnostics", async () => {
  const transport = fakeTransport(() => assert.fail("must not contact compiler"));
  for (const [env, code] of [
    [{}, "CONFIGURATION_MISSING"],
    [{ BLOCKCANVAS_MAP_COMPILER_TOKEN: "invalid-secret" }, "CONFIGURATION_INVALID"],
    [{ ...environment(), BLOCKCANVAS_MAP_COMPILER_PORT: "80" }, "CONFIGURATION_INVALID"],
  ] as const) {
    await assert.rejects(createMapCompilerClient({ env: () => env, request: transport.send })("health", {}), error => {
      assert.ok(isMapCompilerError(error)); assert.equal(error.code, code); assert.equal(error.retryAfterSeconds, 5);
      assert.ok(!String(error).includes("invalid-secret")); assert.ok(!String(error).includes(token)); return true;
    });
  }
  assert.equal(transport.requests, 0);
});

test("direct starts read configured token file only and cache file reads for five seconds", async () => {
  let time = 0, reads = 0, currentToken = token;
  const transport = fakeTransport(({ options, respond }) => {
    assert.equal((options.headers as Record<string, string>).Authorization, `Bearer ${currentToken}`); respond({ version: 1 });
  });
  const call = createMapCompilerClient({ env: () => ({ BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE: "protected/compiler.env" }), request: transport.send,
    now: () => time, readCredentialFile: () => { reads++; return `# protected file\nBLOCKCANVAS_MAP_COMPILER_TOKEN='${currentToken}'\n`; } });
  await call("health", {}); await call("health", {}); assert.equal(reads, 1);
  time = 5_000; currentToken = "b".repeat(64); await call("health", {}); assert.equal(reads, 2);
  const explicit = createMapCompilerClient({ env: () => ({ ...environment(), BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE: "ignored.env" }), request: fakeTransport(({ respond }) => respond({ version: 1 })).send,
    readCredentialFile: () => assert.fail("explicit token must take precedence") });
  await explicit("health", {});
});

test("credential failures are sanitized, cached and recover without launching anything", async () => {
  let time = 0, reads = 0, failure = true;
  const transport = fakeTransport(({ respond }) => respond({ version: 1 }));
  const call = createMapCompilerClient({ env: () => ({ BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE: "secret/path.env" }), request: transport.send,
    now: () => time, readCredentialFile: () => { reads++; if (failure) throw new Error(`EACCES secret/path.env ${token}`); return `BLOCKCANVAS_MAP_COMPILER_TOKEN=${token}`; } });
  for (let i = 0; i < 2; i++) await assert.rejects(call("health", {}), error => {
    assert.ok(isMapCompilerError(error)); assert.equal(error.code, "CREDENTIAL_UNAVAILABLE");
    assert.ok(!String(error).includes("secret/path.env")); assert.ok(!String(error).includes(token)); return true;
  });
  assert.equal(reads, 1); assert.equal(transport.requests, 0);
  time = 5_000; failure = false; await call("health", {}); assert.equal(reads, 2); assert.equal(transport.requests, 1);
});

test("connection failure suppresses repeated work with bounded one to five second backoff", async () => {
  let time = 0;
  const transport = fakeTransport(({ req }) => req.emit("error", new Error(`connect ECONNREFUSED secret ${token}`)));
  const call = createMapCompilerClient({ env: environment, request: transport.send, now: () => time });
  for (const [index, seconds] of [1, 2, 4, 5, 5].entries()) {
    await assert.rejects(call("health", {}), error => {
      assert.ok(isMapCompilerError(error)); assert.equal(error.code, "CONNECTION_FAILED"); assert.equal(error.retryAfterSeconds, seconds);
      assert.ok(!String(error).includes("secret")); assert.ok(!String(error).includes(token)); return true;
    });
    await Promise.all(Array.from({ length: 12 }, () => assert.rejects(call("health", {}), { code: "CONNECTION_FAILED" })));
    assert.equal(transport.requests, index + 1);
    time += seconds * 1_000;
  }
});

test("only one recovery probe runs and successful response reopens normal traffic", async () => {
  let time = 0, pending: PendingRequest | undefined;
  const transport = fakeTransport(request => { if (transport.requests === 1) request.req.emit("error", new Error("offline")); else pending = request; });
  const call = createMapCompilerClient({ env: environment, request: transport.send, now: () => time });
  await assert.rejects(call("health", {}), { code: "CONNECTION_FAILED" });
  time = 1_000;
  const probe = call("health", {});
  await assert.rejects(call("health", {}), { code: "CONNECTION_FAILED", retryAfterSeconds: 1 });
  assert.equal(transport.requests, 2); pending!.respond({ version: 1 }); await probe;
  const healthy = call("health", {}); await Promise.resolve(); pending!.respond({ version: 1 }); await healthy;
  assert.equal(transport.requests, 3);
});

test("credential rotation does not inherit an old endpoint's open circuit", async () => {
  let currentToken = token;
  const transport = fakeTransport(({ options, req, respond }) => {
    if ((options.headers as Record<string, string>).Authorization === `Bearer ${token}`) req.emit("error", new Error("offline"));
    else respond({ version: 1 });
  });
  const call = createMapCompilerClient({ env: () => ({ BLOCKCANVAS_MAP_COMPILER_TOKEN: currentToken }), request: transport.send });
  await assert.rejects(call("health", {}), { code: "CONNECTION_FAILED" });
  currentToken = "b".repeat(64); await call("health", {}); assert.equal(transport.requests, 2);
});

test("source changes, dirty conflicts and source-specific failures do not open the connection circuit", async () => {
  for (const code of ["SOURCE_CHANGED", "DIRTY_CONFLICT", "COMPILER_UNAVAILABLE"]) {
    const transport = fakeTransport(({ respond }) => code === "DIRTY_CONFLICT" ? respond({}, 409) : respond({ error: code }));
    const call = createMapCompilerClient({ env: environment, request: transport.send });
    await assert.rejects(call("health", {}), { code }); await assert.rejects(call("health", {}), { code });
    assert.equal(transport.requests, 2);
  }
});

test("HTTP auth and overload failures have distinct safe codes and suppress immediate retries", async () => {
  for (const [status, code] of [[401, "AUTH_FAILED"], [403, "AUTH_FAILED"], [503, "SERVICE_BUSY"], [429, "SERVICE_BUSY"]] as const) {
    const transport = fakeTransport(({ respond }) => respond({}, status));
    const call = createMapCompilerClient({ env: environment, request: transport.send });
    await assert.rejects(call("health", {}), { code }); await assert.rejects(call("health", {}), { code });
    assert.equal(transport.requests, 1);
  }
});

test("saturated data lane leaves health and source publishing available", async () => {
  let time = 0;
  const transport = fakeTransport(({ bytes, respond }) => JSON.parse(bytes.toString()).command === "page" ? respond({}, 503) : respond({ version: 1 }));
  const call = createMapCompilerClient({ env: environment, request: transport.send, now: () => time });
  await assert.rejects(call("page", { directory: "unused", x: 0, z: 0, revision: "a", encoding: "identity" }), { code: "SERVICE_BUSY", retryAfterSeconds: 1 });
  await assert.rejects(call("mesh", { file: "unused", x: 0, z: 0, options: {} }), { code: "SERVICE_BUSY" });
  await call("health", {}); await call("sources", { sources: [] }); assert.equal(transport.requests, 3);
  time = 1_000; await call("mesh", { file: "unused", x: 0, z: 0, options: {} }); assert.equal(transport.requests, 4);
});

test("invalid protocol responses remain bounded and do not expose their content", async () => {
  const cases: ((pending: PendingRequest) => void)[] = [
    ({ respond }) => respond({}, 200, { "content-length": 100_000_000 }),
    ({ respond }) => respond({}, 200, { "content-length": 1 }),
    ({ respond }) => respond({}, 200, { "content-length": 1_000 }),
    ({ respond }) => respond({}, 200, { "content-type": "text/html" }),
    ({ respond }) => respond({}, 200, {}, Buffer.from("secret-malformed-response")),
    ({ respond }) => respond(null),
  ];
  for (const handle of cases) {
    const transport = fakeTransport(handle), call = createMapCompilerClient({ env: environment, request: transport.send });
    await assert.rejects(call("health", {}), { code: "INVALID_RESPONSE" });
    await assert.rejects(call("health", {}), { code: "INVALID_RESPONSE" }); assert.equal(transport.requests, 1);
  }
});

test("cancellation is preserved and never poisons the connection circuit", async () => {
  let pending: PendingRequest | undefined;
  const transport = fakeTransport(request => { pending = request; });
  const call = createMapCompilerClient({ env: environment, request: transport.send });
  const pre = new AbortController(); pre.abort(new Error("pre-cancelled"));
  await assert.rejects(call("health", {}, pre.signal), /pre-cancelled/); assert.equal(transport.requests, 0);
  const controller = new AbortController(), cancelled = call("health", {}, controller.signal);
  await Promise.resolve(); controller.abort(new Error("cancelled viewer")); await assert.rejects(cancelled, /cancelled viewer/);
  const next = call("health", {}); await Promise.resolve(); pending!.respond({ version: 1 }); await next;
  assert.equal(transport.requests, 2); assert.equal(transport.destroyed, 1);
});

test("falsy abort reasons still reject rather than resolving an empty response", async () => {
  const transport = fakeTransport(() => {}), call = createMapCompilerClient({ env: environment, request: transport.send });
  const controller = new AbortController(), pending = call("health", {}, controller.signal);
  controller.abort(0);
  await assert.rejects(pending, reason => reason === 0);
});

test("timeout destroys transport and uses the same bounded recovery circuit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const transport = fakeTransport(() => {}), call = createMapCompilerClient({ env: environment, request: transport.send });
  const pending = call("health", {}), rejected = assert.rejects(pending, { code: "REQUEST_TIMEOUT", retryAfterSeconds: 1 });
  t.mock.timers.tick(30_000); await rejected;
  await assert.rejects(call("health", {}), { code: "REQUEST_TIMEOUT" });
  assert.equal(transport.requests, 1); assert.equal(transport.destroyed, 1);
});

test("request bound is checked without sending data or opening a circuit", async () => {
  const transport = fakeTransport(({ respond }) => respond({ version: 1 }));
  const call = createMapCompilerClient({ env: environment, request: transport.send });
  await assert.rejects(call("coverage", { directory: "x".repeat(2 * 1024 * 1024) }), { code: "REQUEST_TOO_LARGE" });
  assert.equal(transport.requests, 0); await call("health", {}); assert.equal(transport.requests, 1);
});
