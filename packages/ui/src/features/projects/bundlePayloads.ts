import {
  browserMediaUri,
  isBrowserMediaUri,
  type LocalLibraryController,
  type StoredMediaTarget,
  readBrowserMediaBlob,
  registerBrowserAudio,
  removeOwnedMedia,
  retainStoredMedia,
  browserMediaInventory,
} from '@cesta/client'
import { createStableId } from '@cesta/domain'
import type { Item, Locale, MediaAttachment, StableId } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import {
  projectBundlePayload,
  sha256,
  type ImportedProjectBundle,
  type ProjectBundleAssetInput,
  type ProjectBundleAttachmentInput,
} from '@cesta/export'

/** Reads a stored blob; falls back to FileReader where `Blob.arrayBuffer` is missing. */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('The stored file could not be read.'))
    reader.readAsArrayBuffer(blob)
  })
}

/** Reads the stored bytes of one Asset or attachment of an Item; null when they are missing. */
export type StoredMediaReader = (item: Item, target: StoredMediaTarget) => Promise<Blob | null>

/** The browser profile's reader: bytes kept in IndexedDB under `browser-idb://`. */
export const readBrowserStoredMedia: StoredMediaReader = async (_item, target) => {
  const { storageUri, id } = target.kind === 'asset' ? target.asset : target.attachment
  return isBrowserMediaUri(storageUri, id) ? await readBrowserMediaBlob(id) : null
}

/**
 * Reads the bytes a complete bundle needs. Every managed Asset and attachment must be present: a
 * bundle labelled complete never silently drops a file. `where` names the store in the message.
 */
export async function collectStoredPayloads(
  projectItems: Item[],
  locale: Locale,
  read: StoredMediaReader,
  where: 'browser' | 'library',
): Promise<{ assets: ProjectBundleAssetInput[]; attachments: ProjectBundleAttachmentInput[] }> {
  const assets: ProjectBundleAssetInput[] = []
  const attachments: ProjectBundleAttachmentInput[] = []
  const missing: string[] = []
  for (const item of projectItems) {
    for (const asset of item.audioAssets) {
      if (asset.role === 'external_reference') continue
      const blob = await read(item, { kind: 'asset', asset })
      if (!blob) missing.push(asset.originalFilename)
      else assets.push({ assetId: asset.id, bytes: await readBlobBytes(blob) })
    }
    for (const attachment of item.attachments ?? []) {
      const blob = await read(item, { kind: 'attachment', attachment })
      if (!blob) missing.push(attachment.originalFilename)
      else attachments.push({ attachmentId: attachment.id, bytes: await readBlobBytes(blob) })
    }
  }
  if (missing.length) {
    const shown = missing.slice(0, 5).join(', ')
    const rest = missing.length > 5 ? ` (+${missing.length - 5})` : ''
    const key = where === 'browser' ? 'bundleFilesMissingBrowser' : 'bundleFilesMissingLibrary'
    throw new Error(`${translate(locale, key)} (${missing.length}): ${shown}${rest}`)
  }
  return { assets, attachments }
}

/** Reads the bytes a complete bundle needs from this browser profile. */
export function collectBrowserPayloads(
  projectItems: Item[],
  locale: Locale,
): Promise<{ assets: ProjectBundleAssetInput[]; attachments: ProjectBundleAttachmentInput[] }> {
  return collectStoredPayloads(projectItems, locale, readBrowserStoredMedia, 'browser')
}

/**
 * Stores the bytes a bundle carries in this browser profile and points the
 * imported records at them. Records whose bytes the bundle omitted keep their
 * original storage URI as a reference.
 */
export async function stageBundlePayloads(
  bundle: ImportedProjectBundle,
): Promise<{ items: Item[]; release: () => Promise<void> }> {
  const operationId = createStableId()
  const existing = new Map((await browserMediaInventory()).map((row) => [row.assetId, row]))
  const registered: Array<{ itemId: StableId; id: StableId }> = []
  const release = async () => {
    for (const entry of registered) await removeOwnedMedia(entry.itemId, entry.id, operationId)
  }
  const store = async (
    itemId: StableId,
    id: StableId,
    bytes: Uint8Array,
    name: string,
    type: string,
  ) => {
    const found = existing.get(id)
    if (found) {
      if (
        found.itemId !== itemId ||
        (await sha256(await readBlobBytes(found.blob))) !== (await sha256(bytes))
      )
        throw new Error('Media ID conflict: ' + id)
      await retainStoredMedia(found)
      return
    }
    const copy = new Uint8Array(bytes)
    await registerBrowserAudio(itemId, id, new File([copy.buffer], name, { type }), operationId)
    registered.push({ itemId, id })
  }
  try {
    const items: Item[] = []
    for (const item of bundle.items) {
      const audioAssets = []
      for (const asset of item.audioAssets) {
        const bytes = projectBundlePayload(bundle, 'asset', asset.id)
        if (!bytes) {
          audioAssets.push(asset)
          continue
        }
        await store(item.id, asset.id, bytes, asset.originalFilename, asset.mimeType)
        audioAssets.push({ ...asset, storageUri: browserMediaUri(asset.id) })
      }
      const attachments: MediaAttachment[] = []
      for (const attachment of item.attachments ?? []) {
        const bytes = projectBundlePayload(bundle, 'attachment', attachment.id)
        if (!bytes) {
          attachments.push(attachment)
          continue
        }
        await store(item.id, attachment.id, bytes, attachment.originalFilename, attachment.mimeType)
        attachments.push({ ...attachment, storageUri: browserMediaUri(attachment.id) })
      }
      items.push({
        ...item,
        audioAssets,
        ...(attachments.length ? { attachments } : {}),
      })
    }
    return { items, release }
  } catch (caught) {
    await release()
    throw caught
  }
}

/** File extension for a stored object: from the original filename, else `bin`. */
export function objectExtension(filename: string): string {
  const match = /\.([A-Za-z0-9]{1,16})$/u.exec(filename)
  return match ? match[1]!.toLowerCase() : 'bin'
}

/**
 * Desktop: writes the bytes a bundle carries into the Library's object store, where the native
 * side checks each against the SHA-256 its record declares, and points the imported records at
 * the stored objects. Objects are content-addressed, so one left behind by a failed import is
 * unreferenced and unchanged, never a half-written file.
 */
export async function stageNativeBundlePayloads(
  bundle: ImportedProjectBundle,
  saveBundleObject: NonNullable<LocalLibraryController['saveBundleObject']>,
): Promise<Item[]> {
  const save = async (bytes: Uint8Array, filename: string, mimeType: string, sha256: string) => {
    const copy = new Uint8Array(bytes)
    return saveBundleObject(
      new Blob([copy.buffer], { type: mimeType }),
      objectExtension(filename),
      sha256,
    )
  }
  const items: Item[] = []
  for (const item of bundle.items) {
    const audioAssets = []
    for (const asset of item.audioAssets) {
      const bytes = projectBundlePayload(bundle, 'asset', asset.id)
      if (!bytes) {
        audioAssets.push(asset)
        continue
      }
      const stored = await save(bytes, asset.originalFilename, asset.mimeType, asset.sha256)
      audioAssets.push({ ...asset, storageUri: stored.storageUri })
    }
    const attachments: MediaAttachment[] = []
    for (const attachment of item.attachments ?? []) {
      const bytes = projectBundlePayload(bundle, 'attachment', attachment.id)
      if (!bytes) {
        attachments.push(attachment)
        continue
      }
      const stored = await save(
        bytes,
        attachment.originalFilename,
        attachment.mimeType,
        attachment.sha256,
      )
      attachments.push({ ...attachment, storageUri: stored.storageUri })
    }
    items.push({
      ...item,
      audioAssets,
      ...(attachments.length ? { attachments } : {}),
    })
  }
  return items
}
