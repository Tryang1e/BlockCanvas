import { registerHooks } from "node:module";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

// Map engines: the original native map and the tile map (src/lib/map-tiles, incl. its client/ code).
const sourceRoots = [new URL("../src/lib/native-map/", import.meta.url), new URL("../src/lib/map-tiles/", import.meta.url)];
const paletteSource = new URL("../src/lib/flatPreset.ts", import.meta.url).href;

// Node's native TypeScript loader requires explicit extensions. Restrict adaptation to the map
// engines (each within its own root), including the single existing shared palette dependency.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const root = sourceRoots.find(candidate => context.parentURL?.startsWith(candidate.href));
    if (root && (specifier.startsWith("./") || specifier.startsWith("../"))) {
      const target = new URL(specifier, context.parentURL);
      if (target.protocol === "file:" && !target.search && !target.hash && !extname(fileURLToPath(target))) {
        target.pathname += ".ts";
        if (target.href.startsWith(root.href) || target.href === paletteSource) {
          return nextResolve(target.href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
