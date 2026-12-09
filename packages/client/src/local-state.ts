import type { Activity, Item, Project, ProjectTemplate, UserProfile } from '@cesta/domain'
import { RevisionConflictError, assertSafeSidecarImport, assertValidItem } from '@cesta/domain'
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

export interface LocalArchiveStateRepository {
  scopeId(): Promise<string | null>
  load(expectedScope?: string | null): Promise<RevisionedLocalArchiveState | null>
  save(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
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
    try {
      const transaction = database.transaction('state', 'readonly')
      const completed = transactionDone(transaction)
      const [stored] = await Promise.all([
        requestValue<StoredState | undefined>(transaction.objectStore('state').get('archive')),
        completed,
      ])
      return stored
        ? { format: stored.format, revision: stored.revision, value: stored.value }
        : null
    } finally {
      database.close()
    }
  }

  async save(
    value: LocalArchiveState,
    expectedRevision: number,
    expectedScope?: string | null,
  ): Promise<RevisionedLocalArchiveState> {
    if (expectedScope && expectedScope !== this.databaseName)
      throw new Error('The browser archive changed before saving.')
    const database = await openArchiveDatabase(this.databaseName)
    const transaction = database.transaction('state', 'readwrite')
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
    } finally {
      database.close()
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
    } finally {
      database.close()
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
