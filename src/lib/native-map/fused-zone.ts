import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { brotliDecompress } from "node:zlib";
import { promisify } from "node:util";
import { chunkRevision, validateMapSource } from "./revision";
import { type MapSourceStamp, validSourceStamp } from "./source-stamp";
import { renderChunkMesh } from "./mesh";
import { encodeChunkMesh } from "./mesh-binary";
import { decodeChunkMesh } from "./client-3d";
import { decodeZonePage, validZoneCoordinate, zoneCoordinates, type DecodedZonePage } from "./zone-mesh";
import { geometryRevision, type ZoneMeshInput } from "./zone-mesh-encoder";
import type { PreparedMapArtifact } from "./store";

const HASH = /^[a-f0-9]{64}$/;
const decode = promisify(brotliDecompress);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export type FusedChunkSource = { chunkX: number; chunkZ: number; revision: string; modifiedAt: number; sourceStamp: MapSourceStamp };
export type FusedReusePage = { revision: string; bytes: number; hash: string; identityBytes: number; identityHash: string };
export type FusedZoneInput = { zoneX: number; zoneZ: number; assetsRevision: string; sourceRoot: string; inputRoot: string; regionFile: string;
  chunks: [number, number][]; preparedInputs: PreparedMapArtifact[];
  previous?: { sources: FusedChunkSource[]; pages: FusedReusePage[] } };
export type FusedZoneSummary = { sources: FusedChunkSource[]; geometry: { id: string; revision: string }[]; rawBytes: number[];
  rendered: number; reusedPrepared: number; reusedZone: number; corruptInputs: string[] };
export type FusedZonePrepared = FusedZoneSummary & { members: ZoneMeshInput[] };
export function fusedZoneSummary(prepared: FusedZonePrepared): FusedZoneSummary {
  return { sources: prepared.sources, geometry: prepared.geometry, rawBytes: prepared.rawBytes, rendered: prepared.rendered,
    reusedPrepared: prepared.reusedPrepared, reusedZone: prepared.reusedZone, corruptInputs: prepared.corruptInputs };
}
type Render = (regionFile: string, x: number, z: number) => Promise<{ bytes: Buffer; assetsRevision?: string }>;

/** Reconstruct every BCM2 geometry byte from its canonical zone without float arithmetic. */
export function extractZoneMember(page: DecodedZonePage, x: number, z: number, modifiedAt: number): Buffer {
  const member = page.members.find(value => value.x === x && value.z === z);
  if (!member || !Number.isFinite(modifiedAt) || modifiedAt < 0) throw new Error("Missing reusable zone member");
  const bytes = Buffer.alloc(64 + member.vertexCount * 64 + member.indexCount * 4);
  bytes.write("BCM2", 0, "ascii"); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(member.vertexCount, 8); bytes.writeUInt32LE(member.indexCount, 12);
  bytes.writeInt32LE(x, 16); bytes.writeInt32LE(z, 20); bytes.writeFloatLE(member.minY, 24); bytes.writeFloatLE(member.maxY, 28);
  bytes.writeFloatLE(member.groundY, 32); bytes.writeDoubleLE(modifiedAt, 40);
  bytes.set(new Uint8Array(page.vertices.buffer, page.vertices.byteOffset + member.firstVertex * 64, member.vertexCount * 64), 64);
  for (let index = 0; index < member.indexCount; index++) bytes.writeUInt32LE(page.indices[member.firstIndex + index] - member.firstVertex, 64 + member.vertexCount * 64 + index * 4);
  if (geometryRevision(bytes) !== member.revision) throw new Error("Reusable zone geometry mismatch");
  return bytes;
}

function invalid(message: string) { return Object.assign(new Error(message), { code: "INVALID_ARTIFACT" }); }
function recoverable(error: unknown) { return !!error && typeof error === "object" && "code" in error && ["ENOENT", "ENOTDIR", "INVALID_ARTIFACT"].includes(String(error.code)); }
async function readBounded(file: string, bytes: number, max: number, hash?: string) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > max || hash !== undefined && !HASH.test(hash)) throw invalid("Invalid artifact descriptor");
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== bytes) throw invalid("Invalid artifact size");
  const body = await readFile(file);
  if (body.length !== bytes || hash && digest(body) !== hash) throw invalid("Artifact integrity failure");
  return body;
}

/** Called only inside the shared preparation lane's worker; no chunk is loaded or generated. */
export async function prepareFusedZone(input: FusedZoneInput, render: Render = async (file, x, z) => {
  const mesh = await renderChunkMesh(file, x, z); return { bytes: encodeChunkMesh(mesh), assetsRevision: mesh.assetsRevision };
}): Promise<FusedZonePrepared> {
  if (!validZoneCoordinate(input.zoneX) || !validZoneCoordinate(input.zoneZ) || !HASH.test(input.assetsRevision) ||
    !path.isAbsolute(input.sourceRoot) || !path.isAbsolute(input.inputRoot) || !path.isAbsolute(input.regionFile) ||
    !Array.isArray(input.chunks) || input.chunks.length > 4 || !Array.isArray(input.preparedInputs) || input.preparedInputs.length > 4 ||
    input.previous && (!Array.isArray(input.previous.sources) || input.previous.sources.length > 4 || !Array.isArray(input.previous.pages) || input.previous.pages.length > 4)) throw new Error("Invalid fused zone input");
  const root = await realpath(input.inputRoot), positions = new Set<string>();
  const result: FusedZonePrepared = { members: [], sources: [], geometry: [], rawBytes: [], rendered: 0, reusedPrepared: 0, reusedZone: 0, corruptInputs: [] };
  const pages = new Map<string, DecodedZonePage | null>();
  const reusablePage = async (descriptor: FusedReusePage) => {
    if (pages.has(descriptor.revision)) return pages.get(descriptor.revision)!;
    if (!HASH.test(descriptor.revision) || !HASH.test(descriptor.identityHash)) throw invalid("Invalid reusable page identity");
    let page: DecodedZonePage | null = null;
    try {
      const file = path.join(root, "zones", "pages", `${descriptor.revision}.bcz.br`);
      const canonicalDirectory = await realpath(path.dirname(file));
      if (canonicalDirectory !== path.dirname(file)) throw invalid("Invalid reusable page directory");
      const encoded = await readBounded(file, descriptor.bytes, 32 * 1024 ** 2 + 100_000, descriptor.hash);
      let raw: Buffer;
      try { raw = await decode(encoded, { maxOutputLength: 32 * 1024 ** 2 }); }
      catch { throw invalid("Invalid reusable page encoding"); }
      if (raw.length !== descriptor.identityBytes || digest(raw) !== descriptor.identityHash) throw invalid("Invalid reusable page identity");
      try { page = decodeZonePage(Uint8Array.from(raw).buffer); }
      catch { throw invalid("Invalid reusable page geometry"); }
      if (page.revision !== descriptor.revision || page.assetsRevision !== input.assetsRevision || page.zoneX !== input.zoneX || page.zoneZ !== input.zoneZ) throw invalid("Invalid reusable page scope");
    } catch (error) { if (!recoverable(error)) throw error; }
    pages.set(descriptor.revision, page); return page;
  };
  for (const coordinates of input.chunks) {
    if (!Array.isArray(coordinates) || coordinates.length !== 2) throw new Error("Invalid fused coordinate");
    const [x, z] = coordinates, location = zoneCoordinates(x, z), key = `${x}:${z}`;
    if (location.zoneX !== input.zoneX || location.zoneZ !== input.zoneZ || positions.has(key)) throw new Error("Invalid fused membership");
    positions.add(key);
    await validateMapSource(input.sourceRoot, input.regionFile, x, z);
    const before = await chunkRevision(input.regionFile, x, z);
    let raw: Buffer | null = null;
    const old = input.previous?.sources.find(source => source.chunkX === x && source.chunkZ === z && source.revision === before.revision && validSourceStamp(source.sourceStamp));
    if (old) for (const descriptor of input.previous!.pages) {
      const page = await reusablePage(descriptor);
      if (!page?.members.some(member => member.x === x && member.z === z)) continue;
      try { raw = extractZoneMember(page, x, z, before.modifiedAt); result.reusedZone++; break; }
      catch { /* Fully re-render the affected member when an older cache cannot prove exact reconstruction. */ }
    }
    const prepared = input.preparedInputs.find(entry => entry.chunkX === x && entry.chunkZ === z && entry.revision === before.revision && entry.assetsRevision === input.assetsRevision);
    if (!raw && prepared) {
      try {
        if (!HASH.test(prepared.id) || path.dirname(prepared.file) !== root || path.basename(prepared.file) !== `${prepared.id}.bcm${prepared.encoding === "br" ? ".br" : ""}` ||
          !Number.isSafeInteger(prepared.rawBytes) || prepared.rawBytes < 64 || prepared.rawBytes > 28_000_064) throw invalid("Invalid prepared input path");
        if (!(typeof prepared.hash === "string" && HASH.test(prepared.hash)) && !(typeof prepared.geometryRevision === "string" && HASH.test(prepared.geometryRevision)))
          throw invalid("Prepared input lacks a content proof");
        const encoded = await readBounded(prepared.file, prepared.bytes, 28_100_064, prepared.hash);
        try { raw = prepared.encoding === "br" ? await decode(encoded, { maxOutputLength: 28_000_064 }) : encoded; }
        catch { throw invalid("Invalid prepared input encoding"); }
        try {
          if (raw.length !== prepared.rawBytes || prepared.geometryRevision && geometryRevision(raw) !== prepared.geometryRevision) throw new Error("Invalid identity");
          const mesh = decodeChunkMesh(Uint8Array.from(raw).buffer);
          if (mesh.stride !== 16 || mesh.chunkX !== x || mesh.chunkZ !== z) throw new Error("Invalid member");
        } catch { throw invalid("Invalid prepared input geometry"); }
        result.reusedPrepared++;
      } catch (error) {
        if (!recoverable(error)) throw error;
        result.corruptInputs.push(prepared.id); raw = null;
      }
    }
    if (!raw) {
      const rendered = await render(input.regionFile, x, z);
      if (rendered.assetsRevision !== input.assetsRevision) throw new Error("Fused renderer returned a different atlas");
      raw = rendered.bytes;
      const mesh = decodeChunkMesh(Uint8Array.from(raw).buffer);
      if (mesh.stride !== 16 || mesh.chunkX !== x || mesh.chunkZ !== z) throw new Error("Invalid fused rendered geometry");
      result.rendered++;
    }
    const after = await chunkRevision(input.regionFile, x, z);
    if (before.revision !== after.revision || JSON.stringify(before.sourceStamp) !== JSON.stringify(after.sourceStamp))
      throw Object.assign(new Error("Source changed during fused preparation"), { code: "SOURCE_CHANGED" });
    const revision = geometryRevision(raw);
    result.members.push({ revision, buffer: raw }); result.rawBytes.push(raw.length);
    result.sources.push({ chunkX: x, chunkZ: z, revision: after.revision, modifiedAt: after.modifiedAt, sourceStamp: after.sourceStamp });
    if (prepared) result.geometry.push({ id: prepared.id, revision });
  }
  return result;
}
