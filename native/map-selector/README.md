# Saved chunk selector

This dependency-free Rust module runs only in the map worker. It retains the
authorized coordinate manifest and height hints, culls with the existing JS
camera coefficients, then returns the same stable nearest-first order. It does
not read or modify Minecraft geometry, network policy, or cache authorization.

Build with `node scripts/build-map-wasm.mjs`. The script uses the pinned local
Rust compiler, checks that the module has no imports, and writes an immutable
content-addressed public asset plus its TypeScript manifest. The module uses
fixed arrays (131,072 chunks) and a 16 MiB linear-memory maximum, without heap
allocation, threads, SIMD, or external runtime libraries. No Cargo dependencies
are used; the content-addressed WASM asset is fetched from the same website.

ABI version 1 exports `memory`, `map_selector_abi`, `map_selector_capacity`,
`map_selector_ptr`, `map_selector_reset`, and `map_selector_select`. Pointer kinds
0/1/2/3 expose interleaved i32 coordinates, f64 min/max heights, twelve f64 camera
parameters, and f64 output triples. Reset initializes unknown heights to
[-2050,2050]. Invalid selection returns u32::MAX. The host validates every input
and copies the output before transferring it; resident linear memory never
leaves the worker. Initialization or invocation failure selects the existing JS
implementation in the caller.
