import type { AudioAsset, Item, MediaAttachment } from '@cesta/domain'

const OBJECT_URI =
  /^objects\/sha256\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{64})\.[a-z0-9]{1,16}$/u

/** The Library path component of a stable id, as the native layout writes it. */
export function libraryIdComponent(id: string): string {
  return id.replace(/^urn:uuid:/u, '').replace(/[^A-Za-z0-9-]/gu, '')
}

/** True when `uri` is the content-addressed object whose digest is `sha256`. */
export function isLibraryObjectFor(uri: string, sha256: string): boolean {
  const match = OBJECT_URI.exec(uri)
  if (!match) return false
  const [, first, second, digest] = match
  return digest === sha256.toLowerCase() && digest.startsWith(`${first}${second}`)
}

/** True when `uri` lies inside the derivatives folder of the Asset `assetId`, without traversal. */
export function isLibraryDerivativeOf(uri: string, assetId: string): boolean {
  const component = libraryIdComponent(assetId)
  if (!component || uri.includes('\\')) return false
  const prefix = `derivatives/${component}/`
  if (!uri.startsWith(prefix)) return false
  const rest = uri.slice(prefix.length).split('/')
  return rest.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * The Library file an Audio Asset may be played from: its own object (matching its checksum) or,
 * for an edit render, a file inside its source Asset's derivatives. Anything else, such as a
 * record pointing at another Item's file, resolves to nothing.
 */
export function libraryAudioUri(
  item: Pick<Item, 'id' | 'audioAssets'>,
  asset: AudioAsset,
): string | undefined {
  if (asset.itemId !== item.id) return undefined
  if (isLibraryObjectFor(asset.storageUri, asset.sha256)) return asset.storageUri
  const sourceAssetId = asset.sourceAssetId
  if (
    asset.role === 'edited_derivative' &&
    sourceAssetId &&
    item.audioAssets.some((candidate) => candidate.id === sourceAssetId) &&
    isLibraryDerivativeOf(asset.storageUri, sourceAssetId)
  ) {
    return asset.storageUri
  }
  return undefined
}

/** The Library file an attachment may be shown from: its own object, matching its checksum. */
export function libraryAttachmentUri(
  item: Pick<Item, 'id'>,
  attachment: MediaAttachment,
): string | undefined {
  if (attachment.itemId !== item.id) return undefined
  return isLibraryObjectFor(attachment.storageUri, attachment.sha256)
    ? attachment.storageUri
    : undefined
}
