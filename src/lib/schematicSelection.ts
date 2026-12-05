export type SchematicSelectionItem = { path: string; isFolder: boolean }
export type SelectionRect = { left: number; top: number; width: number; height: number }
export type SchematicSelectionTreeNode = { type: 'file' | 'folder'; path: string; children?: readonly SchematicSelectionTreeNode[] }

export const SCHEMATIC_DRAG_TYPE = 'application/x-blockcanvas-schematic'

export function selectionRect(startX: number, startY: number, endX: number, endY: number): SelectionRect {
  return { left: Math.min(startX, endX), top: Math.min(startY, endY), width: Math.abs(endX - startX), height: Math.abs(endY - startY) }
}

export function rectanglesIntersect(a: SelectionRect, b: SelectionRect): boolean {
  return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
    && a.left < b.left + b.width && a.left + a.width > b.left
    && a.top < b.top + b.height && a.top + a.height > b.top
}

export function mergeSchematicSelection(base: readonly SchematicSelectionItem[], hits: readonly SchematicSelectionItem[]): SchematicSelectionItem[] {
  const seen = new Set<string>()
  return [...base, ...hits].filter(item => {
    const key = `${item.isFolder ? 'd' : 'f'}:${item.path}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function isSchematicGroupSelected(selection: readonly SchematicSelectionItem[], group: readonly SchematicSelectionItem[]): boolean {
  return group.length > 0 && group.every(item => isSchematicItemSelected(selection, item))
}

export function isSchematicItemSelected(selection: readonly SchematicSelectionItem[], item: SchematicSelectionItem): boolean {
  return selection.some(selected => (selected.path === item.path && selected.isFolder === item.isFolder)
    || (selected.isFolder && item.path.startsWith(`${selected.path}/`)))
}

/** Excluding a child dissolves a whole-folder selection into its remaining files.
 * A parent cannot remain selected while an excluded descendant is still inside it.
 */
export function removeSchematicSelection(selection: readonly SchematicSelectionItem[], excluded: readonly SchematicSelectionItem[], tree: readonly SchematicSelectionTreeNode[]): SchematicSelectionItem[] {
  const removed = (item: SchematicSelectionItem) => excluded.some(exclude => (exclude.path === item.path && exclude.isFolder === item.isFolder)
    || (exclude.isFolder && item.path.startsWith(`${exclude.path}/`)))
  const files = schematicFiles(tree)
  return mergeSchematicSelection([], selection.flatMap(item => {
    if (removed(item)) return []
    if (item.isFolder && excluded.some(exclude => exclude.path.startsWith(`${item.path}/`))) {
      return files.filter(file => file.path.startsWith(`${item.path}/`) && !removed(file))
    }
    return [item]
  }))
}

/** Group buttons add missing items, or remove that group alone when all are selected. */
export function toggleSchematicGroup(selection: readonly SchematicSelectionItem[], group: readonly SchematicSelectionItem[], tree: readonly SchematicSelectionTreeNode[] = []): SchematicSelectionItem[] {
  if (!isSchematicGroupSelected(selection, group)) return mergeSchematicSelection(selection, group)
  return removeSchematicSelection(selection, group, tree)
}

export function schematicAncestorFolders(folder: string): string[] {
  const parts = folder.split('/').filter(Boolean)
  return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}

/** Range order is the rendered order, never hidden descendants or pre-search indexes. */
export function schematicRange(visible: readonly SchematicSelectionItem[], anchor: SchematicSelectionItem | null, target: SchematicSelectionItem): SchematicSelectionItem[] {
  const matches = (a: SchematicSelectionItem, b: SchematicSelectionItem) => a.path === b.path && a.isFolder === b.isFolder
  const start = anchor ? visible.findIndex(item => matches(item, anchor)) : -1
  const end = visible.findIndex(item => matches(item, target))
  if (start < 0 || end < 0) return [target]
  return visible.slice(Math.min(start, end), Math.max(start, end) + 1)
}

export function schematicFiles(nodes: readonly SchematicSelectionTreeNode[]): SchematicSelectionItem[] {
  return nodes.flatMap(node => node.type === 'file' ? [{ path: node.path, isFolder: false }] : schematicFiles(node.children || []))
}

export function visibleSchematicItems(nodes: readonly SchematicSelectionTreeNode[], expanded: ReadonlySet<string>): SchematicSelectionItem[] {
  return nodes.flatMap(node => [{ path: node.path, isFolder: node.type === 'folder' }, ...(node.type === 'folder' && expanded.has(node.path) ? visibleSchematicItems(node.children || [], expanded) : [])])
}

export function schematicDragKind(types: readonly string[]): 'files' | 'internal' | null {
  if (types.includes('Files')) return 'files'
  return types.includes(SCHEMATIC_DRAG_TYPE) ? 'internal' : null
}
