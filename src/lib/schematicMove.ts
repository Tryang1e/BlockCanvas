export type SchematicMoveItem = { path: string; isFolder: boolean };

// Matches the storage path limit in schematics.ts. Files may sit inside the eighth folder.
export const MAX_SCHEMATIC_FOLDER_DEPTH = 8;

const depth = (folder: string) => folder ? folder.split("/").length : 0;
const parentOf = (item: string) => item.includes("/") ? item.slice(0, item.lastIndexOf("/")) : "";

/** An ancestor operation already includes its descendants; submit each storage path once. */
export function normalizeSchematicItems(items: readonly SchematicMoveItem[]): SchematicMoveItem[] {
  const unique = [...new Map(items.map(item => [item.path, item])).values()];
  const folders = unique.filter(item => item.isFolder).map(item => item.path);
  return unique.filter(item => !folders.some(folder => item.path.startsWith(`${folder}/`)));
}

/** Paths must already be normalized by safeRelFile/safeRelFolder or come from the server tree. */
export function planSchematicMove(
  items: readonly SchematicMoveItem[],
  destFolder: string,
  allFolderPaths: readonly string[] = [],
): { items: SchematicMoveItem[]; error?: string } {
  const roots = normalizeSchematicItems(items);
  if (roots.some((item) => item.isFolder && (destFolder === item.path || destFolder.startsWith(`${item.path}/`)))) {
    return { items: [], error: "폴더를 자기 자신이나 하위 폴더로 이동할 수 없습니다." };
  }
  const moving = roots.filter((item) => parentOf(item.path) !== destFolder);
  if (!moving.length) return { items: [], error: "선택한 항목이 이미 해당 폴더에 있습니다." };

  for (const item of moving) {
    let targetDepth = depth(destFolder);
    if (item.isFolder) {
      let nestedDepth = 0;
      for (const folder of allFolderPaths) {
        if (folder.startsWith(`${item.path}/`)) nestedDepth = Math.max(nestedDepth, depth(folder) - depth(item.path));
      }
      targetDepth += 1 + nestedDepth;
    }
    if (targetDepth > MAX_SCHEMATIC_FOLDER_DEPTH) {
      return { items: [], error: `하위 폴더를 포함해 최대 ${MAX_SCHEMATIC_FOLDER_DEPTH}단계까지만 이동할 수 있습니다.` };
    }
  }
  return { items: moving };
}
