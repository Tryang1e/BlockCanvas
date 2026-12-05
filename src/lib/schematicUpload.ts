/** Match upload route destination normalization without importing its server filesystem code.
 * This is an identity key, not validation: the API still validates every name and folder.
 */
export function schematicUploadTargetKey(name: string, targetPath?: string, ownerId?: string): string {
  const basename = name.replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
  // Shared uploads send owner only and therefore always target that owner's root.
  const folder = ownerId ? '' : (targetPath || '').replace(/\\/g, '/').split('/').filter(Boolean).join('/')
  return JSON.stringify([ownerId || '', folder ? `${folder}/${basename}` : basename])
}

export function schematicUploadNameError(original: string, requested: string): string | null {
  const name = requested.trim()
  if (!name || name.length > 100 || !/^[\w가-힣 .()\-]+$/.test(name)) return '100자 이내의 파일 이름을 입력하세요. 폴더 경로와 특수문자는 사용할 수 없습니다.'
  if (name.split('.').pop()?.toLowerCase() !== original.split('.').pop()?.toLowerCase()) return '원래 파일의 확장자를 그대로 두세요.'
  return null
}

/** Keep the server's 100-character basename limit and the original format. */
export function schematicVersionName(name: string, uniqueId: string): string {
  const dot = name.lastIndexOf('.')
  const extension = name.slice(dot)
  const id = uniqueId.replace(/-/g, '').slice(0, 12).toLowerCase()
  if (dot < 1 || !/^[a-f0-9]{12}$/.test(id)) throw new Error('Invalid schematic version name')
  const suffix = ` (v-${id})`
  const basename = name.slice(0, dot).slice(0, 100 - suffix.length - extension.length).trim() || 'schematic'
  return `${basename}${suffix}${extension}`
}
