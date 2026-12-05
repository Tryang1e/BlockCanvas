import { Resolver } from "node:dns/promises";
import type { SrvRecord } from "node:dns";
import { createConnection, type Socket } from "node:net";
import { createHmac, randomUUID } from "node:crypto";

// This service deliberately has no caller-supplied address or port.
export const PUBLIC_MINECRAFT_ADDRESS = "mc.craftopia.work";
const DEFAULT_PORT = 25565;
const DEADLINE_MS = 3_000;
const CACHE_MS = 60_000;
const MAX_PACKET_BYTES = 256 * 1024;
const OPERATOR_RANGE = "1.21.11–26.3";

type CapabilitiesReason = "not_configured" | "timeout" | "unavailable" | "invalid_response" | "no_common_protocols" | "unsupported_topology";
export type PublicSupportedVersions = {
  range: string;
  source: "operator" | "viaversion";
  detection: "unverified" | "verified";
  versions: string[] | null;
  protocols: number[] | null;
  reason: CapabilitiesReason | null;
  operatorRange: string;
};

export type PublicStatusReason =
  | "timeout"
  | "dns_error"
  | "connection_error"
  | "invalid_response"
  | "service_unavailable";

type StatusDetails = {
  advertisedVersion: string;
  protocol: number;
  players: { online: number; max: number };
};

export type MinecraftStatusObservation = {
  status: "online" | "unknown";
  reason: PublicStatusReason | null;
  checkedAt: string;
  advertisedVersion: string | null;
  protocol: number | null;
  players: { online: number; max: number } | null;
  supportedVersions: PublicSupportedVersions;
};

export type PublicMinecraftStatus = MinecraftStatusObservation & {
  address: typeof PUBLIC_MINECRAFT_ADDRESS;
  cache: { ttlSeconds: number; ageSeconds: number; cached: boolean; stale: false };
};

class StatusError extends Error {
  readonly reason: PublicStatusReason;
  constructor(reason: PublicStatusReason) {
    super(reason);
    this.reason = reason;
  }
}

function invalid(): never {
  throw new StatusError("invalid_response");
}

// Only packet IDs and lengths are decoded here, so negative/overlong VarInts
// are invalid. Incomplete headers return null until the next TCP chunk arrives.
function readVarInt(data: Buffer, offset: number): { value: number; bytes: number } | null {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= data.length) return null;
    const byte = data[offset + i];
    if (i === 4 && (byte & 0xf8) !== 0) invalid();
    value += (byte & 0x7f) * 2 ** (i * 7);
    if ((byte & 0x80) === 0) {
      if (i > 0 && byte === 0) invalid();
      return { value, bytes: i + 1 };
    }
  }
  return invalid();
}

function encodeVarInt(input: number): Buffer {
  let value = input >>> 0;
  const bytes: number[] = [];
  do {
    const byte = value & 0x7f;
    value >>>= 7;
    bytes.push(value ? byte | 0x80 : byte);
  } while (value);
  return Buffer.from(bytes);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function playerCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff;
}

function projectStatus(value: unknown): StatusDetails {
  if (!record(value) || !record(value.version) || !record(value.players)) invalid();
  const { name, protocol } = value.version;
  const { online, max } = value.players;
  if (typeof name !== "string" || name.length === 0 || name.length > 256) invalid();
  if (typeof protocol !== "number" || !Number.isInteger(protocol) || protocol < -1 || protocol > 0x7fffffff) invalid();
  if (!playerCount(online) || !playerCount(max)) invalid();
  const advertisedVersion = Array.from(name)
    .filter((char) => {
      const code = char.codePointAt(0)!;
      return code >= 32 && !(code >= 127 && code <= 159);
    })
    .join("")
    .trim();
  if (!advertisedVersion) invalid();
  // Never spread the upstream object: MOTD, favicon, player sample/name/UUID
  // and any plugin extension remain private. A version label is not a support range.
  return { advertisedVersion, protocol, players: { online, max } };
}

/** Incremental Java status-packet parser; bounded independently of TCP chunking. */
export class MinecraftStatusPacketDecoder {
  private readonly buffer = Buffer.alloc(MAX_PACKET_BYTES + 5);
  private received = 0;

  push(chunk: Buffer): StatusDetails | null {
    if (chunk.length > this.buffer.length - this.received) invalid();
    chunk.copy(this.buffer, this.received);
    this.received += chunk.length;
    const data = this.buffer.subarray(0, this.received);
    const length = readVarInt(data, 0);
    if (!length) return null;
    if (length.value < 3 || length.value > MAX_PACKET_BYTES) invalid();
    const end = length.bytes + length.value;
    if (this.received < end) return null;
    if (this.received !== end) invalid();
    const packet = data.subarray(length.bytes, end);
    const id = readVarInt(packet, 0);
    if (!id || id.value !== 0) invalid();
    const textLength = readVarInt(packet, id.bytes);
    if (!textLength || textLength.value === 0) invalid();
    const textOffset = id.bytes + textLength.bytes;
    if (textOffset + textLength.value !== packet.length) invalid();
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(packet.subarray(textOffset));
      return projectStatus(JSON.parse(text) as unknown);
    } catch {
      return invalid();
    }
  }
}

type ProbeDependencies = {
  resolveSrv: (hostname: string, signal: AbortSignal) => Promise<SrvRecord[]>;
  connect: (options: { host: string; port: number }) => Socket;
  now: () => number;
  random: () => number;
  deadlineMs: number;
  capabilities: (signal: AbortSignal) => Promise<PublicSupportedVersions>;
};

function operatorVersions(reason: CapabilitiesReason): PublicSupportedVersions {
  return { range: OPERATOR_RANGE, source: "operator", detection: "unverified", versions: null, protocols: null, reason, operatorRange: OPERATOR_RANGE };
}

type CapabilityVersion = { protocol: number; name: string; includedVersions: string[] };
type Capabilities = {
  versions: CapabilityVersion[];
  serverId?: string;
  entryServers?: string[];
  forcedHosts?: Record<string, string[]>;
  forwardingMode?: string;
  translatorPresent?: boolean;
};

function stringList(value: unknown, maxLength = 256): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maxLength &&
    value.every((entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 128);
}

function validateCapabilities(value: unknown, source: "paper-via" | "velocity", now: number): Capabilities {
  if (!record(value) || value.success !== true || value.schemaVersion !== 1 || value.source !== source ||
    typeof value.checkedAt !== "string") invalid();
  const checkedAt = Date.parse(value.checkedAt);
  if (!Number.isFinite(checkedAt) || now - checkedAt > 120_000 || checkedAt - now > 30_000) invalid();
  if (!Array.isArray(value.versions) || value.versions.length === 0 || value.versions.length > 256) invalid();
  const protocols = new Set<number>();
  const versions = value.versions.map((entry: unknown) => {
    if (!record(entry) || !playerCount(entry.protocol) || typeof entry.name !== "string" ||
      entry.name.length === 0 || entry.name.length > 128 || !stringList(entry.includedVersions) ||
      !entry.includedVersions.every((name) => /^\d+(?:\.\d+){1,2}$/.test(name)) ||
      protocols.has(entry.protocol)) invalid();
    protocols.add(entry.protocol);
    return { protocol: entry.protocol, name: entry.name, includedVersions: [...new Set(entry.includedVersions)] };
  });
  if (source === "paper-via") {
    if (typeof value.serverId !== "string" || !value.serverId || value.serverId.length > 128) invalid();
    return { versions, serverId: value.serverId };
  }
  if (!stringList(value.entryServers, 32) || !record(value.forcedHosts) ||
    Object.keys(value.forcedHosts).length > 128 || typeof value.forwardingMode !== "string" ||
    typeof value.translatorPresent !== "boolean") invalid();
  const forcedHosts: Record<string, string[]> = {};
  for (const [host, targets] of Object.entries(value.forcedHosts)) {
    if (host.length > 253 || !stringList(targets, 32)) invalid();
    // No untrusted object spread or prototype assignment.
    Object.defineProperty(forcedHosts, host.toLowerCase(), { value: [...targets], enumerable: true });
  }
  return { versions, entryServers: [...value.entryServers], forcedHosts, forwardingMode: value.forwardingMode, translatorPresent: value.translatorPresent };
}

/** A bounded response reader also covers a server that never finishes its body. */
async function capabilityJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const limit = 128 * 1024;
  if (Number(response.headers.get("content-length")) > limit || !response.body) invalid();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await untilAborted(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > limit) invalid();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

type CapabilityDependencies = {
  paperUrl?: string;
  velocityUrl?: string;
  secret?: string;
  fetch: typeof fetch;
  now: () => number;
};

export function createMinecraftCapabilitiesProbe(overrides: Partial<CapabilityDependencies> = {}) {
  return async (signal: AbortSignal): Promise<PublicSupportedVersions> => {
    if (process.env.MINECRAFT_LINK_ENABLED === "0") return operatorVersions("not_configured");
    const deps: CapabilityDependencies = {
      paperUrl: process.env.MINECRAFT_API_URL,
      velocityUrl: process.env.MINECRAFT_VELOCITY_API_URL,
      secret: process.env.MINECRAFT_API_SECRET,
      fetch, now: Date.now, ...overrides,
    };
    if (!deps.paperUrl || !deps.velocityUrl || !deps.secret || Buffer.byteLength(deps.secret, "utf8") < 32 || !deps.secret.trim() ||
      deps.secret === "blockcanvas-super-secret-key") return operatorVersions("not_configured");
    const secret = deps.secret;
    const request = async (base: string, source: "paper-via" | "velocity") => {
      const url = new URL(`${base.replace(/\/$/, "")}/api/server/capabilities`);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid();
      const timestamp = String(Math.floor(deps.now() / 1000));
      const body = JSON.stringify({ nonce: randomUUID(), purpose: "minecraft-public-status" });
      const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
      const response = await untilAborted(deps.fetch(url, {
        method: "POST", body, signal, redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Timestamp": timestamp, "X-Signature": signature },
      }), signal);
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new StatusError("service_unavailable");
      }
      return validateCapabilities(await capabilityJson(response, signal), source, deps.now());
    };
    try {
      const [paper, velocity] = await Promise.all([request(deps.paperUrl, "paper-via"), request(deps.velocityUrl, "velocity")]);
      // Unknown proxy translators/routing can change which backend accepts a
      // client. Never label a simple native-protocol intersection as verified then.
      const entry = velocity.forcedHosts?.[PUBLIC_MINECRAFT_ADDRESS] ?? velocity.entryServers!;
      if (velocity.translatorPresent || !["NONE", "LEGACY", "BUNGEEGUARD", "MODERN"].includes(velocity.forwardingMode!.toUpperCase()) ||
        entry.length !== 1 || entry[0] !== paper.serverId) return operatorVersions("unsupported_topology");
      const proxyByProtocol = new Map(velocity.versions.map((entry) => [entry.protocol, entry]));
      const protocols: number[] = [];
      const names = new Set<string>();
      for (const version of paper.versions) {
        const proxy = proxyByProtocol.get(version.protocol);
        if (!proxy) continue;
        const sharedNames = version.includedVersions.filter((name) => proxy.includedVersions.includes(name));
        if (!sharedNames.length) continue;
        protocols.push(version.protocol);
        sharedNames.forEach((name) => names.add(name));
      }
      if (!protocols.length) return operatorVersions("no_common_protocols");
      const versions = [...names].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      const list = versions.join(", ");
      // Never synthesize min–max: accepted protocol/version sets can have holes.
      return {
        range: list.length <= 160 ? list : `${versions.length} versions (see versions)`,
        source: "viaversion", detection: "verified", versions,
        protocols: protocols.sort((a, b) => a - b), reason: null, operatorRange: OPERATOR_RANGE,
      };
    } catch (error) {
      return operatorVersions(signal.aborted ? "timeout" : error instanceof StatusError && error.reason === "invalid_response" ? "invalid_response" : "unavailable");
    }
  };
}

async function serviceRecords(hostname: string, signal: AbortSignal): Promise<SrvRecord[]> {
  const resolver = new Resolver({ timeout: DEADLINE_MS, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await resolver.resolveSrv(hostname);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new StatusError("timeout"));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function resolveEndpoint(deps: ProbeDependencies, signal: AbortSignal) {
  let records: SrvRecord[];
  try {
    records = await untilAborted(deps.resolveSrv(`_minecraft._tcp.${PUBLIC_MINECRAFT_ADDRESS}`, signal), signal);
  } catch (error) {
    if (signal.aborted) throw new StatusError("timeout");
    const code = record(error) ? error.code : undefined;
    // An absent SRV record means the default host/port; a DNS outage does not.
    if (code === "ENODATA" || code === "ENOTFOUND") return { host: PUBLIC_MINECRAFT_ADDRESS, port: DEFAULT_PORT };
    throw new StatusError("dns_error");
  }
  if (!records.length) return { host: PUBLIC_MINECRAFT_ADDRESS, port: DEFAULT_PORT };
  if (records.length > 32) throw new StatusError("dns_error");
  if (records.some((entry) => entry.name === ".")) throw new StatusError("service_unavailable");
  if (records.some((entry) =>
    typeof entry.name !== "string" || entry.name.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i.test(entry.name) ||
    !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535 ||
    !Number.isInteger(entry.priority) || entry.priority < 0 || entry.priority > 65535 ||
    !Number.isInteger(entry.weight) || entry.weight < 0 || entry.weight > 65535
  )) throw new StatusError("dns_error");
  const priority = Math.min(...records.map((entry) => entry.priority));
  const candidates = records.filter((entry) => entry.priority === priority);
  const total = candidates.reduce((sum, entry) => sum + entry.weight, 0);
  let selected = candidates[Math.floor(deps.random() * candidates.length)];
  if (total > 0) {
    let ticket = deps.random() * total;
    selected = candidates[candidates.length - 1];
    for (const entry of candidates) {
      ticket -= entry.weight;
      if (ticket < 0) { selected = entry; break; }
    }
  }
  return { host: selected.name.replace(/\.$/, ""), port: selected.port };
}

function statusRequest(port: number): Buffer {
  const hostname = Buffer.from(PUBLIC_MINECRAFT_ADDRESS, "utf8");
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  // Protocol -1 asks for the advertised status without claiming a supported client.
  // The virtual host stays the public address even when SRV selects another target.
  const handshake = Buffer.concat([Buffer.from([0]), encodeVarInt(-1), encodeVarInt(hostname.length), hostname, portBytes, Buffer.from([1])]);
  return Buffer.concat([encodeVarInt(handshake.length), handshake, Buffer.from([1, 0])]);
}

function queryStatus(endpoint: { host: string; port: number }, deps: ProbeDependencies, signal: AbortSignal): Promise<StatusDetails> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new StatusError("timeout")); return; }
    const socket = deps.connect(endpoint);
    const decoder = new MinecraftStatusPacketDecoder();
    let settled = false;
    const finish = (error: StatusError | null, result?: StatusDetails) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      socket.destroy();
      if (error) reject(error);
      else resolve(result!);
    };
    const abort = () => finish(new StatusError("timeout"));
    signal.addEventListener("abort", abort, { once: true });
    socket.setNoDelay(true);
    socket.once("connect", () => {
      if (!settled) socket.write(statusRequest(endpoint.port));
    });
    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      try {
        const result = decoder.push(chunk);
        if (result) finish(null, result);
      } catch {
        finish(new StatusError("invalid_response"));
      }
    });
    socket.once("error", () => finish(new StatusError("connection_error")));
    socket.once("end", () => finish(new StatusError("invalid_response")));
    socket.once("close", () => finish(new StatusError("connection_error")));
  });
}

function unknown(reason: PublicStatusReason, now: number): MinecraftStatusObservation {
  return { status: "unknown", reason, checkedAt: new Date(now).toISOString(), advertisedVersion: null, protocol: null, players: null, supportedVersions: operatorVersions("unavailable") };
}

/** Dependencies make DNS, fragmented TCP and the shared deadline testable offline. */
export function createMinecraftStatusProbe(overrides: Partial<ProbeDependencies> = {}) {
  const deps: ProbeDependencies = {
    resolveSrv: serviceRecords, connect: createConnection, now: Date.now, random: Math.random, deadlineMs: DEADLINE_MS,
    capabilities: createMinecraftCapabilitiesProbe(),
    ...overrides,
  };
  return async (): Promise<MinecraftStatusObservation> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.deadlineMs);
    try {
      const ping = (async (): Promise<MinecraftStatusObservation> => {
        try {
          const endpoint = await resolveEndpoint(deps, controller.signal);
          const details = await queryStatus(endpoint, deps, controller.signal);
          return { status: "online", reason: null, checkedAt: new Date(deps.now()).toISOString(), ...details, supportedVersions: operatorVersions("unavailable") };
        } catch (error) {
          return unknown(controller.signal.aborted ? "timeout" : error instanceof StatusError ? error.reason : "connection_error", deps.now());
        }
      })();
      const capabilities = untilAborted(deps.capabilities(controller.signal), controller.signal)
        .catch(() => operatorVersions(controller.signal.aborted ? "timeout" : "unavailable"));
      const [observation, supportedVersions] = await Promise.all([ping, capabilities]);
      return { ...observation, supportedVersions };
    } finally {
      clearTimeout(timer);
      controller.abort(); // Also close a sibling capability request after early failure.
    }
  };
}

type StatusCacheState = {
  snapshot?: { value: MinecraftStatusObservation; at: number };
  pending?: Promise<MinecraftStatusObservation> | null;
};

export function createMinecraftPublicStatusService(
  probe = createMinecraftStatusProbe(),
  now: () => number = Date.now,
  state: StatusCacheState = {},
) {
  return async (): Promise<PublicMinecraftStatus> => {
    const snapshot = state.snapshot;
    const age = snapshot ? now() - snapshot.at : Infinity;
    const cached = snapshot !== undefined && age >= 0 && age < CACHE_MS;
    let observation: MinecraftStatusObservation;
    if (cached) {
      observation = snapshot!.value;
    } else {
      if (!state.pending) {
        state.pending = probe()
          .catch(() => unknown("connection_error", now()))
          .then((value) => { state.snapshot = { value, at: Date.parse(value.checkedAt) }; return value; })
          .finally(() => { state.pending = null; });
      }
      observation = await state.pending;
    }
    // Expired results are never served while refreshing. Failed revalidation
    // replaces a prior online result with unknown, not a stale online badge.
    return {
      status: observation.status,
      reason: observation.reason,
      checkedAt: observation.checkedAt,
      advertisedVersion: observation.advertisedVersion,
      protocol: observation.protocol,
      players: observation.players ? { ...observation.players } : null,
      address: PUBLIC_MINECRAFT_ADDRESS,
      supportedVersions: {
        ...observation.supportedVersions,
        versions: observation.supportedVersions.versions ? [...observation.supportedVersions.versions] : null,
        protocols: observation.supportedVersions.protocols ? [...observation.supportedVersions.protocols] : null,
      },
      cache: {
        ttlSeconds: CACHE_MS / 1000,
        ageSeconds: Math.max(0, Math.floor((now() - Date.parse(observation.checkedAt)) / 1000)),
        cached,
        stale: false,
      },
    };
  };
}

// Single process cache, shared across HMR/module re-evaluation. No DB access;
// credentials stay server-side and are never returned. Each process has its own cache.
const globalStatus = globalThis as typeof globalThis & {
  __bcPublicMinecraftStatusCacheV1?: StatusCacheState;
};
const publicStatusService = createMinecraftPublicStatusService(
  createMinecraftStatusProbe(), Date.now, globalStatus.__bcPublicMinecraftStatusCacheV1 ??= {},
);

export async function getPublicMinecraftStatus(): Promise<PublicMinecraftStatus> {
  return publicStatusService();
}
