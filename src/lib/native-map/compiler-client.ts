import { readFileSync } from "node:fs";
import { request } from "node:http";
import { resolve } from "node:path";
import { deserialize } from "node:v8";
import { parse } from "dotenv";
import { compilerConfiguration, COMPILER_REQUEST_BYTES, COMPILER_RESPONSE_BYTES, type CompilerCommand, type CompilerCommands } from "./compiler-protocol";

export const MAP_COMPILER_ERROR_CODES = ["CONFIGURATION_MISSING", "CONFIGURATION_INVALID", "CREDENTIAL_UNAVAILABLE", "AUTH_FAILED", "CONNECTION_FAILED", "REQUEST_TIMEOUT", "SERVICE_BUSY", "INVALID_RESPONSE", "REQUEST_TOO_LARGE", "SOURCE_CHANGED", "DIRTY_CONFLICT", "COMPILER_UNAVAILABLE"] as const;
export type MapCompilerErrorCode = typeof MAP_COMPILER_ERROR_CODES[number];

/** Safe to classify in public handlers; never retains credentials, paths or OS errors. */
export class MapCompilerError extends Error {
  readonly code: MapCompilerErrorCode;
  readonly retryAfterSeconds: number;
  constructor(code: MapCompilerErrorCode, retryAfterSeconds = 5) {
    super(`Map compiler unavailable (${code})`);
    this.name = "MapCompilerError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
export function isMapCompilerError(error: unknown): error is MapCompilerError { return error instanceof MapCompilerError; }
export function nativeMapCompilerEnabled() { return process.env.BLOCKCANVAS_MAP_COMPILER === "1"; }

type ClientDependencies = {
  env?: () => Record<string, string | undefined>;
  request?: typeof request;
  now?: () => number;
  readCredentialFile?: (file: string) => string;
};
type Circuit = { port: number; token: string; failures: number; retryAt: number; probing: boolean; generation: number; code: MapCompilerErrorCode; busyUntil: { data: number; control: number } };
const CREDENTIAL_CACHE_MS = 5_000;

/** Isolated factory also permits transport tests without opening a server or port. */
export function createMapCompilerClient(dependencies: ClientDependencies = {}) {
  const env = dependencies.env ?? (() => process.env), send = dependencies.request ?? request, now = dependencies.now ?? Date.now;
  const readCredential = dependencies.readCredentialFile ?? ((file: string) => readFileSync(file, "utf8"));
  let credential: { file: string; expiresAt: number; token?: string; error?: MapCompilerErrorCode } | undefined;
  let circuit: Circuit | undefined;

  function configuration() {
    const values = env();
    let token = values.BLOCKCANVAS_MAP_COMPILER_TOKEN;
    if (!token) {
      const file = values.BLOCKCANVAS_MAP_COMPILER_TOKEN_FILE;
      if (!file) throw new MapCompilerError("CONFIGURATION_MISSING");
      // Direct next start/dev also use the configured protected file. This reads
      // credentials only; it never launches a compiler or falls back to web CPU.
      const path = resolve(file);
      if (!credential || credential.file !== path || credential.expiresAt <= now()) {
        credential = { file: path, expiresAt: now() + CREDENTIAL_CACHE_MS };
        try {
          const candidate = parse(readCredential(path)).BLOCKCANVAS_MAP_COMPILER_TOKEN;
          if (/^[a-f0-9]{64}$/.test(candidate ?? "")) credential.token = candidate;
          else credential.error = "CONFIGURATION_INVALID";
        } catch { credential.error = "CREDENTIAL_UNAVAILABLE"; }
      }
      if (credential.error) throw new MapCompilerError(credential.error);
      token = credential.token;
    }
    try { return compilerConfiguration({ ...values, BLOCKCANVAS_MAP_COMPILER_TOKEN: token }); }
    catch { throw new MapCompilerError("CONFIGURATION_INVALID"); }
  }

  /** Internal loopback only. Public routes must authorize and acquire shared QoS before calling. */
  return async function call<K extends CompilerCommand>(command: K, input: CompilerCommands[K]["input"], signal?: AbortSignal): Promise<CompilerCommands[K]["output"]> {
    if (signal?.aborted) throw signal.reason ?? new Error("Map request aborted");
    const { port, token } = configuration();
    const bytes = Buffer.from(JSON.stringify({ command, input }));
    if (bytes.length > COMPILER_REQUEST_BYTES) throw new MapCompilerError("REQUEST_TOO_LARGE");
    // Keep just the current endpoint. Credential rotation must not inherit a
    // failed connection's circuit, and old in-flight calls cannot change it.
    if (!circuit || circuit.port !== port || circuit.token !== token) {
      circuit = { port, token, failures: 0, retryAt: 0, probing: false, generation: 0, code: "CONNECTION_FAILED", busyUntil: { data: 0, control: 0 } };
    }
    const state = circuit;
    if (state.retryAt > now() || state.probing) {
      throw new MapCompilerError(state.code, Math.max(1, Math.ceil((state.retryAt - now()) / 1_000)));
    }
    const lane = command === "mesh" || command === "page" ? "data" : "control";
    if (state.busyUntil[lane] > now()) throw new MapCompilerError("SERVICE_BUSY", 1);
    const probe = state.failures > 0, generation = state.generation;
    if (probe) state.probing = true;
    return new Promise((resolveCall, reject) => {
      let settled = false, req: ReturnType<typeof request> | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
      const abort = () => { finish(signal?.reason ?? new Error("Map request aborted")); req?.destroy(); };
      const finish = (error?: unknown, value?: CompilerCommands[K]["output"], connectionFailure = false) => {
        if (settled) return;
        settled = true;
        if (deadline !== undefined) clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
        if (probe) state.probing = false;
        if (isMapCompilerError(error) && error.code === "SERVICE_BUSY") {
          // A saturated data lane must not stop registry/health control calls.
          state.busyUntil[lane] = now() + 1_000;
          if (state.generation === generation) { state.failures = 0; state.retryAt = 0; }
          error = new MapCompilerError("SERVICE_BUSY", 1);
        } else if (connectionFailure && isMapCompilerError(error)) {
          state.failures = Math.min(4, state.failures + 1);
          const seconds = Math.min(5, 2 ** (state.failures - 1));
          state.retryAt = now() + seconds * 1_000;
          state.code = error.code;
          state.generation++;
          error = new MapCompilerError(error.code, seconds);
        } else if (error === undefined || (isMapCompilerError(error) && ["SOURCE_CHANGED", "DIRTY_CONFLICT", "COMPILER_UNAVAILABLE"].includes(error.code))) {
          // An application-level failure still proves the service is reachable.
          // A success predating another failed request must not reopen it.
          if (state.generation === generation) { state.failures = 0; state.retryAt = 0; }
        }
        if (error !== undefined) reject(error); else resolveCall(value!);
      };
      try {
        req = send({ hostname: "127.0.0.1", port, path: "/rpc", method: "POST", agent: false,
          headers: { "Content-Type": "application/json", "Content-Length": bytes.length, Authorization: `Bearer ${token}` } }, res => {
          if (settled) { res.destroy(); return; }
          if (res.statusCode !== 200) {
            const code = res.statusCode === 401 || res.statusCode === 403 ? "AUTH_FAILED" : res.statusCode === 409 ? "DIRTY_CONFLICT" : res.statusCode === 429 || res.statusCode === 503 ? "SERVICE_BUSY" : "COMPILER_UNAVAILABLE";
            finish(new MapCompilerError(code, code === "DIRTY_CONFLICT" ? 1 : 5), undefined, code !== "DIRTY_CONFLICT");
            res.destroy(); return;
          }
          const declared = Number(res.headers["content-length"]);
          if (res.headers["content-type"] !== "application/vnd.blockcanvas.compiler" || !Number.isSafeInteger(declared) || declared < 1 || declared > COMPILER_RESPONSE_BYTES) {
            finish(new MapCompilerError("INVALID_RESPONSE"), undefined, true); res.destroy(); return;
          }
          const parts: Buffer[] = []; let length = 0;
          res.on("data", (part: Buffer) => {
            if (settled) return;
            length += part.length;
            if (length > declared || length > COMPILER_RESPONSE_BYTES) { finish(new MapCompilerError("INVALID_RESPONSE"), undefined, true); res.destroy(); }
            else parts.push(part);
          });
          res.on("error", () => finish(new MapCompilerError("CONNECTION_FAILED"), undefined, true));
          res.on("aborted", () => finish(new MapCompilerError("INVALID_RESPONSE"), undefined, true));
          res.on("end", () => {
            if (settled) return;
            try {
              if (length !== declared) throw new Error();
              const value = deserialize(Buffer.concat(parts, length));
              if (!value || typeof value !== "object") throw new Error();
              if (value.error) { finish(new MapCompilerError(value.error === "SOURCE_CHANGED" ? "SOURCE_CHANGED" : "COMPILER_UNAVAILABLE", 1)); return; }
              finish(undefined, value);
            } catch { finish(new MapCompilerError("INVALID_RESPONSE"), undefined, true); }
          });
        });
        deadline = setTimeout(() => { finish(new MapCompilerError("REQUEST_TIMEOUT"), undefined, true); req?.destroy(); }, 30_000);
        req.on("error", () => finish(new MapCompilerError("CONNECTION_FAILED"), undefined, true));
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) { abort(); return; }
        req.end(bytes);
      } catch { finish(new MapCompilerError("CONNECTION_FAILED"), undefined, true); req?.destroy(); }
    });
  };
}

export const mapCompilerCall = createMapCompilerClient();
