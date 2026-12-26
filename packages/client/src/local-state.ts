import type { Activity, Item, Project, ProjectTemplate, UserProfile } from '@cesta/domain'
import { RevisionConflictError, assertSafeSidecarImport, assertValidItem } from '@cesta/domain'
import { conflictingImportId, storedNotes } from './sidecar-context.js'
import { protectNewLinks } from './score-links.js'
import { openArchiveDatabase, requestValue, transactionDone } from './indexeddb.js'

export interface LocalArchiveState {
  projects: Project[]
  activities: Activity[]
  projectTemplates: ProjectTemplate[]
  attribution: UserProfile
  /** Versioned workstation envelope; validated by the workstation loader. */
  workstation: string
}

export interface RevisionedLocalArchiveState {
  format: 'cesta-local-archive@1'
  revision: number
  value: LocalArchiveState
}

export interface MediaRelease {
  itemId: string
  id: string
}
export interface LocalArchiveStateRepository {
  cleanupQueue?(finished?: MediaRelease[]): Promise<MediaRelease[]>
  replaceArchive?(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    previous: Item[],
    operationId: string,
  ): Promise<RevisionedLocalArchiveState>
  lastReplacement?(): Promise<string | undefined>
  scopeId(): Promise<string | null>
  load(expectedScope?: string | null): Promise<RevisionedLocalArchiveState | null>
  save(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
    releases?: MediaRelease[],
    sourceItems?: readonly Item[],
  ): Promise<RevisionedLocalArchiveState>
  commitBundle?(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
  ): Promise<RevisionedLocalArchiveState>
  subscribe?(listener: () => void): () => void
}

interface StoredState extends RevisionedLocalArchiveState {
  key: 'archive'
}

export class BrowserLocalArchiveStateRepository implements LocalArchiveStateRepository {
  private readonly channel?: BroadcastChannel
  private readonly itemChannel?: BroadcastChannel
  private readonly listeners = new Set<() => void>()

  constructor(private readonly databaseName: string) {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`${databaseName}:state`)
      this.channel.onmessage = () => this.listeners.forEach((listener) => listener())
      this.itemChannel = new BroadcastChannel(`${databaseName}:items`)
    }
  }

  async scopeId(): Promise<string> {
    return this.databaseName
  }

  async load(expectedScope?: string | null): Promise<RevisionedLocalArchiveState | null> {
    if (expectedScope && expectedScope !== this.databaseName)
      throw new Error('The browser archive changed before loading.')
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction('state', 'readonly')
    const completed = transactionDone(transaction)
    const [stored] = await Promise.all([
      requestValue<StoredState | undefined>(transaction.objectStore('state').get('archive')),
      completed,
    ])
    return stored ? { format: stored.format, revision: stored.revision, value: stored.value } : null
  }

  async save(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
    releases: MediaRelease[] = [],
    sourceItems?: readonly Item[],
  ): Promise<RevisionedLocalArchiveState> {
    if (expectedScope && expectedScope !== this.databaseName)
      throw new Error('The browser archive changed before saving.')
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction(['items', 'state'], 'readwrite')
    const completed = transactionDone(transaction)
    try {
      const store = transaction.objectStore('state')
      const current = await requestValue<StoredState | undefined>(store.get('archive'))
      const actual = current?.revision ?? 0
      if (actual !== expectedRevision) throw new RevisionConflictError(expectedRevision, actual)
      const next: StoredState = {
        key: 'archive',
        format: 'cesta-local-archive@1',
        revision: actual + 1,
        value: structuredClone(value),
      }
      if (current)
        await protectNewLinks(
          transaction.objectStore('items'),
          current.value.workstation,
          next.value.workstation,
          sourceItems,
        )
      if (releases.length) {
        const queue = await requestValue<{ entries: MediaRelease[] } | undefined>(
          store.get('media-cleanup'),
        )
        store.put({ key: 'media-cleanup', entries: [...(queue?.entries ?? []), ...releases] })
      }
      store.put(next)
      await completed
      this.channel?.postMessage(next.revision)
      return { format: next.format, revision: next.revision, value: next.value }
    } catch (caught) {
      try {
        transaction.abort()
      } catch {
        /* Already committed or aborted. */
      }
      void completed.catch(() => undefined)
      throw caught
    }
  }

  async commitBundle(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
  ): Promise<RevisionedLocalArchiveState> {
    if (expectedScope && expectedScope !== this.databaseName)
      throw new Error('The browser archive changed before importing.')
    const valid = items.map(assertValidItem)
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction(['items', 'state'], 'readwrite')
    const completed = transactionDone(transaction)
    try {
      const states = transaction.objectStore('state')
      const storedItems = transaction.objectStore('items')
      const currentRequest = requestValue<StoredState | undefined>(states.get('archive'))
      const existingRequests = valid.map((item) =>
        requestValue<Item | undefined>(storedItems.get(item.id)),
      )
      const [current, ...existing] = await Promise.all([currentRequest, ...existingRequests])
      const actual = current?.revision ?? 0
      if (actual !== expectedRevision) throw new RevisionConflictError(expectedRevision, actual)
      valid.forEach((item, index) => assertSafeSidecarImport(existing[index], item))
      const conflict = conflictingImportId(
        valid,
        await requestValue<Item[]>(storedItems.getAll()),
        storedNotes(value.workstation),
      )
      if (conflict) throw new Error(`The identifier ${conflict} is already in use.`)
      const next: StoredState = {
        key: 'archive',
        format: 'cesta-local-archive@1',
        revision: actual + 1,
        value: structuredClone(value),
      }
      for (const item of valid) storedItems.put(structuredClone(item))
      states.put(next)
      await completed
      this.channel?.postMessage(next.revision)
      this.itemChannel?.postMessage('changed')
      return { format: next.format, revision: next.revision, value: next.value }
    } catch (caught) {
      try {
        transaction.abort()
      } catch {
        /* Already committed or aborted. */
      }
      void completed.catch(() => undefined)
      throw caught
    }
  }

  async cleanupQueue(finished: MediaRelease[] = []): Promise<MediaRelease[]> {
    const db = await openArchiveDatabase(this.databaseName)
    const tx = db.transaction('state', 'readwrite')
    const done = transactionDone(tx)
    const store = tx.objectStore('state')
    const queue = await requestValue<{ entries: MediaRelease[] } | undefined>(
      store.get('media-cleanup'),
    )
    const entries = (queue?.entries ?? []).filter(
      (entry) => !finished.some((f) => f.itemId === entry.itemId && f.id === entry.id),
    )
    if (finished.length) store.put({ key: 'media-cleanup', entries })
    await done
    return entries
  }

  async lastReplacement(): Promise<string | undefined> {
    const db = await openArchiveDatabase(this.databaseName)
    return (
      await requestValue<{ id: string } | undefined>(
        db.transaction('state').objectStore('state').get('replacement'),
      )
    )?.id
  }

  /** Replace the snapshot only if both the workstation and the full Item set are unchanged. */
  async replaceArchive(
    items: Item[],
    value: LocalArchiveState,
    expectedRevision: number,
    previous: Item[],
    operationId: string,
  ): Promise<RevisionedLocalArchiveState> {
    const valid = items.map(assertValidItem)
    const db = await openArchiveDatabase(this.databaseName)
    const tx = db.transaction(['state', 'items'], 'readwrite')
    const done = transactionDone(tx)
    try {
      const state = tx.objectStore('state')
      const records = tx.objectStore('items')
      const [document, current] = await Promise.all([
        requestValue<StoredState | undefined>(state.get('archive')),
        requestValue<Item[]>(records.getAll()),
      ])
      const revision = document?.revision ?? 0
      if (revision !== expectedRevision) throw new RevisionConflictError(expectedRevision, revision)
      const versions = new Map(previous.map((item) => [item.id, item.revision]))
      if (
        current.length !== versions.size ||
        current.some((item) => !versions.has(item.id) || versions.get(item.id) !== item.revision)
      )
        throw new Error('The Library changed. Reload before replacing it.')
      const next: StoredState = {
        key: 'archive',
        format: 'cesta-local-archive@1',
        revision: revision + 1,
        value: structuredClone(value),
      }
      records.clear()
      for (const item of valid) records.add(item)
      state.put(next)
      state.put({ key: 'replacement', id: operationId })
      state.delete('media-cleanup')
      await done
      this.channel?.postMessage(next.revision)
      this.itemChannel?.postMessage('changed')
      return { format: next.format, revision: next.revision, value: next.value }
    } catch (error) {
      try {
        tx.abort()
      } catch {
        /* Transaction already closed. */
      }
      await done.catch(() => undefined)
      throw error
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    this.listeners.clear()
    this.channel?.close()
    this.itemChannel?.close()
  }
}
