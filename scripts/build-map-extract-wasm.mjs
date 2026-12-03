// Builds native/map-extract (Rust, no_std) for the pinned local wasm32v1-none toolchain.
// Server-side only: the module is loaded by scripts/map-extract.mjs workers, never served publicly.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rustc = process.env.BLOCKCANVAS_RUSTC || path.join(root, "tools/rust/1.99.1/bin/rustc.exe");
const target = "wasm32v1-none";
const source = path.join(root, "native/map-extract/src/lib.rs");
const outputDirectory = path.join(root, "native/map-extract/target");
const output = path.join(outputDirectory, "map-extract.wasm");
const memoryCap = 64 * 1024 * 1024;
if (!existsSync(rustc)) throw new Error(`Pinned Rust compiler unavailable: ${rustc}`);
mkdirSync(outputDirectory, { recursive: true });
const args = ["--edition=2021", "--crate-type=cdylib", "--target", target, "-C", "opt-level=3", "-C", "panic=abort", "-C", "lto=fat",
  "-C", "codegen-units=1", "-C", "strip=symbols", "-C", `link-arg=--max-memory=${memoryCap}`, "-C", "link-arg=-zstack-size=1048576",
  "-C", "link-arg=--stack-first", source, "-o", `${output}.tmp`];
const built = spawnSync(rustc, args, { cwd: root, encoding: "utf8", windowsHide: true });
if (built.error || built.status !== 0) throw new Error(`Rust map extractor build failed: ${built.error?.message || built.stderr}`);
const body = readFileSync(`${output}.tmp`);
const wasmModule = new WebAssembly.Module(body);
if (WebAssembly.Module.imports(wasmModule).length) throw new Error("Map extractor must have no imports");
const instance = new WebAssembly.Instance(wasmModule);
if (instance.exports.mx_abi() !== 1 || instance.exports.mx_limits(0) !== 32 || instance.exports.memory.buffer.byteLength > memoryCap) throw new Error("Invalid map extractor ABI");
renameSync(`${output}.tmp`, output);
const version = spawnSync(rustc, ["--version"], { encoding: "utf8", windowsHide: true });
const info = { bytes: body.length, sha256: createHash("sha256").update(body).digest("hex"), memoryBytes: instance.exports.memory.buffer.byteLength,
  rustc: version.stdout.trim(), target, sourceSha256: createHash("sha256").update(readFileSync(source)).digest("hex"), args: args.slice(0, -3) };
writeFileSync(path.join(outputDirectory, "build.json"), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info));
