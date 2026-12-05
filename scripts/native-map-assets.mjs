// Run with Node24 --experimental-transform-types --import ./scripts/native-map-register.mjs.
// Source is a locally installed/extracted Minecraft client assets/minecraft directory.
import { getBlockAssets, prepareBlockAssets } from "../src/lib/native-map/block-assets.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";

try {
  if (process.argv.includes("--verify")) {
    const assets = await getBlockAssets();
    const source = path.resolve(process.env.BLOCKCANVAS_MAP_ASSETS_DIR || ".blockcanvas-map-cache/assets-source/26.3/assets/minecraft");
    const report = JSON.parse(await readFile(process.env.BLOCKCANVAS_MAP_BLOCK_REPORT || path.join(source, "..", "..", "generated", "reports", "blocks.json"), "utf8"));
    let states = 0, defaults = 0, invisibleDefaults = 0;
    const failures = [];
    for (const [name, block] of Object.entries(report)) {
      for (const state of [{ default: true }, ...block.states]) {
        try {
          const model = assets.resolver.resolve(name, state.properties || {});
          if (model.fallback) failures.push(name);
          if (!state.properties) { defaults++; if (model.invisible) invisibleDefaults++; } else states++;
        } catch { failures.push(name); }
      }
    }
    const result = { revision: assets.revision, registeredBlockTypes: Object.keys(report).length, checkedStatesAndDefaults: states + defaults, invisibleDefaultEntries: invisibleDefaults, failedBlocks: [...new Set(failures)], missingModels: [...assets.resolver.missingModels], missingTextures: [...assets.resolver.missingTextures], approximatedBlockTypes: [...assets.resolver.approximatedBlocks].sort() };
    console.log(JSON.stringify(result, null, 2));
    if (result.failedBlocks.length || result.missingModels.length || result.missingTextures.length) process.exitCode = 1;
  } else {
    const assets = await prepareBlockAssets();
    console.log(JSON.stringify(assets.manifest, null, 2));
  }
} catch {
  console.error("Map assets could not be prepared. Set BLOCKCANVAS_MAP_ASSETS_DIR to assets/minecraft and BLOCKCANVAS_MAP_BLOCK_REPORT to the matching official generated/reports/blocks.json.");
  process.exitCode = 1;
}
