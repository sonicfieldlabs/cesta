import { isStableId } from '@cesta/domain'
export function parsePublicId(pathname: string) {
  const part = /^\/public\/projects\/([^/]+)\/?$/u.exec(pathname)?.[1]
  if (!part) return
  try {
    const id = decodeURIComponent(part)
    return isStableId(id) ? id : undefined
  } catch {
    return
  }
}
