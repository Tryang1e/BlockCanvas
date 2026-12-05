import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHmac } from "node:crypto";
import type { Socket } from "node:net";
import {
  MinecraftStatusPacketDecoder,
  createMinecraftCapabilitiesProbe,
  createMinecraftPublicStatusService,
  createMinecraftStatusProbe,
  PUBLIC_MINECRAFT_ADDRESS,
  type MinecraftStatusObservation,
  type PublicSupportedVersions,
} from "../../src/lib/minecraftPublicStatus.ts";

const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const operator: PublicSupportedVersions = {
  range: "1.21.11–26.3", source: "operator", detection: "unverified",
  versions: null, protocols: null, reason: "not_configured", operatorRange: "1.21.11–26.3",
};
const statusJson = {
  version: { name: "Velocity 26.3", protocol: 999 },
  players: { online: 7, max: 100, sample: [{ name: "private-player", id: "private-uuid" }] },
  description: { text: "private-motd" }, favicon: "private-image",
  modinfo: { private: true }, supportedVersions: ["not-authoritative"],
};

function varInt(input: number) {
  const bytes: number[] = [];
  let value = input;
  do {
    const part = value & 0x7f;
    value >>>= 7;
    bytes.push(value ? part | 0x80 : part);
  } while (value);
  return Buffer.from(bytes);
}

function frameJson(json: unknown) {
  const data = Buffer.from(JSON.stringify(json));
  const payload = Buffer.concat([Buffer.from([0]), varInt(data.length), data]);
  return Buffer.concat([varInt(payload.length), payload]);
}

function online(): MinecraftStatusObservation {
  return {
    status: "online", reason: null, checkedAt: new Date(NOW).toISOString(),
    advertisedVersion: "Velocity 26.3", protocol: 999, players: { online: 7, max: 100 },
    supportedVersions: operator,
  };
}

class FakeSocket extends EventEmitter {
  destroyed = false;
  written: Buffer[] = [];
  onWrite?: () => void;
  setNoDelay() { return this; }
  write(data: Buffer) { this.written.push(data); this.onWrite?.(); return true; }
  destroy() { this.destroyed = true; return this; }
}

function connection(socket: FakeSocket, reply = frameJson(statusJson)) {
  socket.onWrite = () => {
    socket.emit("data", reply.subarray(0, 1));
    socket.emit("data", reply.subarray(1));
  };
  return () => {
    queueMicrotask(() => socket.emit("connect"));
    return socket as unknown as Socket;
  };
}

test("fragmented packet/VarInts decode only public status fields", () => {
  const bytes = frameJson(statusJson);
  const decoder = new MinecraftStatusPacketDecoder();
  for (let index = 0; index < bytes.length - 1; index++) {
    assert.equal(decoder.push(bytes.subarray(index, index + 1)), null);
  }
  assert.deepEqual(decoder.push(bytes.subarray(-1)), {
    advertisedVersion: "Velocity 26.3", protocol: 999, players: { online: 7, max: 100 },
  });
});

test("rejects malformed/negative/noncanonical lengths before allocating upstream-sized buffers", () => {
  for (const bytes of [
    Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80]),
    Buffer.from([0xff, 0xff, 0xff, 0xff, 0x0f]),
    Buffer.from([0x83, 0x00]),
    varInt(256 * 1024 + 1),
    Buffer.alloc(256 * 1024 + 6),
  ]) {
    assert.throws(() => new MinecraftStatusPacketDecoder().push(bytes), /invalid_response/);
  }
});

test("rejects invalid JSON, UTF-8, packet IDs, lengths and extra packet data", () => {
  for (const bytes of [
    Buffer.from([3, 0, 1, 123]), // truncated JSON
    Buffer.from([4, 0, 2, 0xc3, 0x28]), // malformed UTF-8
    Buffer.from([3, 1, 1, 48]), // wrong packet ID
    Buffer.from([3, 0, 2, 48]), // declared string too long
    Buffer.concat([frameJson(statusJson), Buffer.from([0])]),
  ]) {
    assert.throws(() => new MinecraftStatusPacketDecoder().push(bytes), /invalid_response/);
  }
  for (const json of [null, [], {}, { ...statusJson, players: { online: -1, max: 100 } },
    { ...statusJson, version: { name: "x", protocol: 1.5 } }]) {
    assert.throws(() => new MinecraftStatusPacketDecoder().push(frameJson(json)), /invalid_response/);
  }
});

test("SRV target/port are used while handshake retains the fixed public virtual host", async () => {
  const socket = new FakeSocket();
  let endpoint: unknown;
  const connect = connection(socket);
  const probe = createMinecraftStatusProbe({
    resolveSrv: async (query) => {
      assert.equal(query, "_minecraft._tcp.mc.craftopia.work");
      return [
        { name: "low-priority.example", port: 25565, priority: 20, weight: 1 },
        { name: "proxy.example.", port: 25566, priority: 10, weight: 1 },
      ];
    },
    connect: (options) => { endpoint = options; return connect(); },
    now: () => NOW, capabilities: async () => operator,
  });
  assert.equal((await probe()).status, "online");
  assert.deepEqual(endpoint, { host: "proxy.example", port: 25566 });
  assert.ok(socket.written[0].includes(Buffer.from(PUBLIC_MINECRAFT_ADDRESS)));
  assert.ok(!socket.written[0].includes(Buffer.from("proxy.example")));
  assert.deepEqual(socket.written[0].subarray(-5), Buffer.from([0x63, 0xde, 1, 1, 0]));
  assert.equal(socket.destroyed, true);
});

test("only absent SRV records fall back; resolver errors and unavailable SRV do not", async () => {
  for (const code of ["ENODATA", "ENOTFOUND"]) {
    const socket = new FakeSocket();
    const connect = connection(socket);
    const result = await createMinecraftStatusProbe({
      resolveSrv: async () => { throw Object.assign(new Error("internal-details"), { code }); },
      connect: (target) => {
        assert.deepEqual(target, { host: PUBLIC_MINECRAFT_ADDRESS, port: 25565 });
        return connect();
      },
      capabilities: async () => operator,
    })();
    assert.equal(result.status, "online");
  }
  for (const [resolveSrv, reason] of [
    [async () => { throw new Error("internal-dns-address"); }, "dns_error"],
    [async () => [{ name: ".", port: 0, priority: 0, weight: 0 }], "service_unavailable"],
  ] as const) {
    const result = await createMinecraftStatusProbe({
      resolveSrv, connect: () => { throw new Error("must not connect"); },
      capabilities: async () => operator,
    })();
    assert.equal(result.reason, reason);
    assert.equal(result.status, "unknown");
    assert.equal(result.players, null);
    assert.ok(!JSON.stringify(result).includes("internal"));
  }
});

test("one deadline covers DNS and TCP, destroys the socket, and aborts capability requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const socket = new FakeSocket();
  let capabilitySignal: AbortSignal | undefined;
  const pending = createMinecraftStatusProbe({
    resolveSrv: () => new Promise((resolve) => setTimeout(() => resolve([]), 2_000)),
    connect: () => socket as unknown as Socket,
    capabilities: (signal) => { capabilitySignal = signal; return new Promise(() => {}); },
  })();
  t.mock.timers.tick(2_000);
  // Flush the DNS/async endpoint continuations before advancing the shared clock.
  for (let i = 0; i < 8; i++) await Promise.resolve();
  t.mock.timers.tick(1_000);
  const result = await pending;
  assert.equal(result.reason, "timeout");
  assert.equal(result.supportedVersions.reason, "timeout");
  assert.equal(socket.destroyed, true);
  assert.equal(capabilitySignal?.aborted, true);
});

test("DNS that never settles still respects the total deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const pending = createMinecraftStatusProbe({
    resolveSrv: () => new Promise(() => {}),
    connect: () => { throw new Error("must not connect"); },
    capabilities: async () => operator,
  })();
  t.mock.timers.tick(3_000);
  assert.equal((await pending).reason, "timeout");
});

test("closed connections, resets and malformed responses are unknown, never confirmed offline", async () => {
  for (const event of ["error", "end", "data"] as const) {
    const socket = new FakeSocket();
    const result = await createMinecraftStatusProbe({
      resolveSrv: async () => [],
      connect: () => {
        queueMicrotask(() => socket.emit(event, event === "data" ? Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]) : new Error("private-host")));
        return socket as unknown as Socket;
      },
      capabilities: async () => operator,
    })();
    assert.equal(result.status, "unknown");
    assert.equal(result.advertisedVersion, null);
    assert.equal(socket.destroyed, true);
    assert.ok(!JSON.stringify(result).includes("private-host"));
  }
});

test("60-second cache coalesces concurrent requests and never serves expired online data after failure", async () => {
  let now = NOW;
  let calls = 0;
  let release!: (observation: MinecraftStatusObservation) => void;
  const service = createMinecraftPublicStatusService(() => {
    calls++;
    return new Promise((resolve) => { release = resolve; });
  }, () => now);
  const first = service(), concurrent = service();
  assert.equal(calls, 1);
  release(online());
  const [a, b] = await Promise.all([first, concurrent]);
  assert.equal(a.status, "online");
  assert.deepEqual(a, b);
  now += 59_999;
  assert.equal((await service()).cache.cached, true);
  assert.equal(calls, 1);
  now++;
  const refresh = service();
  assert.equal(calls, 2);
  release({ ...online(), status: "unknown", reason: "timeout", checkedAt: new Date(now).toISOString(), players: null, protocol: null, advertisedVersion: null });
  const failure = await refresh;
  assert.equal(failure.status, "unknown");
  assert.equal(failure.cache.stale, false);
  assert.equal(failure.cache.ageSeconds, 0);
  assert.equal(failure.players, null);
  assert.equal((await service()).cache.cached, true); // Failure results are also rate-limited.
});

test("cache expiry is measured from the ping observation, not a later capability response", async () => {
  let now = NOW + 3_000;
  let calls = 0;
  const service = createMinecraftPublicStatusService(async () => { calls++; return online(); }, () => now);
  assert.equal((await service()).cache.ageSeconds, 3);
  now = NOW + 59_999;
  assert.equal((await service()).cache.cached, true);
  now = NOW + 60_000;
  await service();
  assert.equal(calls, 2);
});

const version = (protocol: number, ...names: string[]) => ({ protocol, name: names.join("/"), includedVersions: names });
function capabilityFixtures() {
  return {
    paper: {
      success: true, schemaVersion: 1, source: "paper-via", serverId: "main", minecraftVersion: "26.3",
      checkedAt: new Date(NOW).toISOString(), versions: [version(100, "1.20.1"), version(101, "1.21.11"), version(102, "26.2"), version(103, "26.3")],
    },
    proxy: {
      success: true, schemaVersion: 1, source: "velocity", entryServers: ["main"],
      forcedHosts: {}, forwardingMode: "MODERN", translatorPresent: false,
      checkedAt: new Date(NOW).toISOString(), versions: [version(100, "1.20.1"), version(102, "26.2")],
    },
  };
}

test("capability requests use fresh HMAC nonces and expose the exact intersection, including holes and versions below the operator guide", async () => {
  const { paper, proxy } = capabilityFixtures();
  const secret = "unit-test-secret-not-a-live-key-32bytes";
  const nonces = new Set<string>();
  const probe = createMinecraftCapabilitiesProbe({
    paperUrl: "http://paper.test", velocityUrl: "http://proxy.test", secret, now: () => NOW,
    fetch: async (input, init) => {
      const headers = new Headers(init!.headers);
      const body = String(init!.body);
      assert.equal(init!.method, "POST");
      assert.equal(init!.redirect, "error");
      assert.equal(headers.get("X-Signature"), createHmac("sha256", secret).update(`${headers.get("X-Timestamp")}.${body}`).digest("hex"));
      const parsed = JSON.parse(body);
      assert.equal(parsed.purpose, "minecraft-public-status");
      nonces.add(parsed.nonce);
      assert.equal(new URL(String(input)).pathname, "/api/server/capabilities");
      return Response.json(String(input).includes("paper.test") ? paper : proxy);
    },
  });
  const result = await probe(new AbortController().signal);
  assert.equal(nonces.size, 2);
  assert.equal(result.detection, "verified");
  assert.deepEqual(result.versions, ["1.20.1", "26.2"]);
  assert.deepEqual(result.protocols, [100, 102]);
  assert.equal(result.range, "1.20.1, 26.2");
  assert.equal(result.operatorRange, "1.21.11–26.3");
  assert.ok(!JSON.stringify(result).includes("main"));
});

test("disabled Link does not probe either plugin even when credentials and URLs remain configured", async () => {
  const previous = process.env.MINECRAFT_LINK_ENABLED;
  process.env.MINECRAFT_LINK_ENABLED = "0";
  try {
    const probe = createMinecraftCapabilitiesProbe({
      paperUrl: "http://paper.test", velocityUrl: "http://velocity.test", secret: "s".repeat(64),
      fetch: async () => { assert.fail("disabled Link must never make an HTTP request"); },
    });
    assert.deepEqual(await probe(new AbortController().signal), operator);
  } finally {
    if (previous === undefined) delete process.env.MINECRAFT_LINK_ENABLED;
    else process.env.MINECRAFT_LINK_ENABLED = previous;
  }
});

test("missing config, failed/oversized/malformed/stale capability data and uncertain routing never become verified", async () => {
  const result = await createMinecraftCapabilitiesProbe({ secret: "", fetch: async () => { throw new Error("must not fetch"); } })(new AbortController().signal);
  assert.equal(result.reason, "not_configured");
  for (const mode of ["http", "oversized", "stale", "translator", "route", "malformed"] as const) {
    const { paper, proxy } = capabilityFixtures();
    const probe = createMinecraftCapabilitiesProbe({
      paperUrl: "http://paper.test", velocityUrl: "http://proxy.test", secret: "unit-test-secret-not-a-live-key-32bytes", now: () => NOW,
      fetch: async (input) => {
        if (mode === "http") return new Response("", { status: 503 });
        if (mode === "oversized") return new Response("x".repeat(128 * 1024 + 1));
        if (mode === "malformed") return Response.json({ ...paper, versions: [{ protocol: 1, name: "x", includedVersions: ["1.0–99.0"] }] });
        if (mode === "stale") paper.checkedAt = new Date(NOW - 121_000).toISOString();
        if (mode === "translator") proxy.translatorPresent = true;
        if (mode === "route") proxy.entryServers = ["different-server"];
        return Response.json(String(input).includes("paper.test") ? paper : proxy);
      },
    });
    const fallback = await probe(new AbortController().signal);
    assert.equal(fallback.detection, "unverified", mode);
    assert.equal(fallback.source, "operator", mode);
    assert.equal(fallback.versions, null, mode);
  }
});

test("capability body stalls respect abort rather than hanging after HTTP headers", async () => {
  const controller = new AbortController();
  const pending = createMinecraftCapabilitiesProbe({
    paperUrl: "http://paper.test", velocityUrl: "http://proxy.test", secret: "unit-test-secret-not-a-live-key-32bytes", now: () => NOW,
    fetch: async () => new Response(new ReadableStream({ start() {} })),
  })(controller.signal);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  controller.abort();
  assert.equal((await pending).reason, "timeout");
});

test("duplicate protocols, wrong schema, future timestamps, unknown forwarding and disjoint sets cannot claim a verified range", async () => {
  for (const mode of ["duplicate", "schema", "future", "forwarding", "disjoint"] as const) {
    const { paper, proxy } = capabilityFixtures();
    if (mode === "duplicate") paper.versions.push(paper.versions[0]);
    if (mode === "schema") paper.schemaVersion = 2;
    if (mode === "future") paper.checkedAt = new Date(NOW + 31_000).toISOString();
    if (mode === "forwarding") proxy.forwardingMode = "UNRECOGNIZED";
    if (mode === "disjoint") proxy.versions = [version(200, "27.0")];
    const result = await createMinecraftCapabilitiesProbe({
      paperUrl: "http://paper.test", velocityUrl: "http://proxy.test",
      secret: "unit-test-secret-not-a-live-key-32bytes", now: () => NOW,
      fetch: async (input) => Response.json(String(input).includes("paper.test") ? paper : proxy),
    })(new AbortController().signal);
    assert.equal(result.detection, "unverified", mode);
    assert.equal(result.reason, mode === "disjoint" ? "no_common_protocols" : mode === "forwarding" ? "unsupported_topology" : "invalid_response", mode);
  }
});
