import { useListField, useListPosition } from '../../components/archiveListState.js'
import { ArchiveFilters } from '../../components/ArchiveFilters.js'
import { Headphones, Search } from 'lucide-react'
import { memo, useMemo } from 'react'
import {
  listeningRecordAuthorship,
  type ActorKind,
  type Item,
  type ListeningRecord,
  type Locale,
  type Project,
  type StableId,
  type UserProfile,
} from '@cesta/domain'
import { useStableCallback } from '../../components/useStableCallback.js'
import {
  actorKindLabel,
  currentListeningRecords,
  formatDate,
  localDateKey,
  projectName,
} from '../../utils.js'
import { translate, type MessageKey } from '@cesta/i18n'

export type ListeningAuthorshipFilter = 'all' | 'human' | 'agentic'
export type ListeningDateRole = 'listened' | 'created'

export interface ListeningArchiveViewProps {
  items: Item[]
  projects: Project[]
  users: UserProfile[]
  locale: Locale
  onOpenItem: (id: StableId) => void
}

interface ListeningArchiveEntry {
  item: Item
  record: ListeningRecord
  tags: string[]
}

const LISTENING_PAGE_SIZE = 40

export function ListeningArchiveView({
  items,
  projects,
  users,
  locale,
  onOpenItem,
}: ListeningArchiveViewProps) {
  const position = useListPosition<HTMLElement>()
  const [history, setHistory] = useListField('history', false)
  const [query, setQuery] = useListField('query', '')
  const [authorship, setAuthorship] = useListField<ListeningAuthorshipFilter>('authorship', 'all')
  const [actorKind, setActorKind] = useListField<'all' | ActorKind>('actorKind', 'all')
  const [projectId, setProjectId] = useListField('projectId', 'all')
  const [tag, setTag] = useListField('tag', 'all')
  const [dateRole, setDateRole] = useListField<ListeningDateRole>('dateRole', 'listened')
  const [dateFrom, setDateFrom] = useListField('dateFrom', '')
  const [dateTo, setDateTo] = useListField('dateTo', '')
  const [visibleLimit, setVisibleLimit] = useListField('visibleLimit', LISTENING_PAGE_SIZE)
  const openRow = useStableCallback(onOpenItem)

  const userNames = useMemo(
    () =>
      new Map(
        users.flatMap((user) => [
          [user.id, user.displayName] as const,
          [user.actorId, user.displayName] as const,
        ]),
      ),
    [users],
  )
  const entries = useMemo<ListeningArchiveEntry[]>(
    () =>
      items.flatMap((item) =>
        currentListeningRecords(item, history).map((record) => ({
          item,
          record,
          tags: listeningTags(item, record),
        })),
      ),
    [items, history],
  )
  const tags = useMemo(
    () =>
      [...new Set(entries.flatMap((entry) => entry.tags))].sort((left, right) =>
        left.localeCompare(right),
      ),
    [entries],
  )

  const filteredEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase()
    return entries
      .filter(({ item, record, tags: entryTags }) => {
        const author = userNames.get(record.authorIdentityId) ?? record.authorIdentityId
        const provenance = record.agentProvenance
        const searchable = [
          record.title,
          record.body,
          record.context,
          record.method,
          item.title,
          item.summary,
          ...entryTags,
          author,
          provenance?.model,
          provenance?.modelVersion,
          provenance?.providerOrRuntime,
          provenance?.harness,
        ]
          .filter((value): value is string => Boolean(value))
          .join(' ')
          .toLocaleLowerCase()
        if (normalizedQuery && !searchable.includes(normalizedQuery)) return false
        if (!matchesAuthorship(record, authorship)) return false
        if (actorKind !== 'all' && record.actorKind !== actorKind) return false
        if (projectId !== 'all' && item.projectId !== projectId) return false
        if (tag !== 'all' && !entryTags.includes(tag)) return false

        const date = localDateKey(recordDate(record, dateRole))
        if (dateFrom && (!date || date < dateFrom)) return false
        if (dateTo && (!date || date > dateTo)) return false
        return true
      })
      .sort((left, right) =>
        (recordDate(right.record, dateRole) ?? '').localeCompare(
          recordDate(left.record, dateRole) ?? '',
        ),
      )
  }, [actorKind, authorship, dateFrom, dateRole, dateTo, entries, projectId, query, tag, userNames])

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleLimit),
    [filteredEntries, visibleLimit],
  )

  function clearFilters() {
    setHistory(false)
    setQuery('')
    setAuthorship('all')
    setActorKind('all')
    setProjectId('all')
    setTag('all')
    setDateRole('listened')
    setDateFrom('')
    setDateTo('')
  }

  return (
    <section {...position} className="standard-page listening-archive-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{translate(locale, 'archive')}</span>
          <h1>{translate(locale, 'listeningRecords')}</h1>
          <p>{translate(locale, 'currentAttributableSeparateAccountsFromHumans')}</p>
        </div>
        <div className="heading-actions">
          <span>
            {entries.length} {translate(locale, 'currentRecords')}
          </span>
        </div>
      </header>
      <label className="checkbox-field">
        <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
        {translate(locale, 'historyMode')}
      </label>

      <div className="search-field">
        <Search aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={translate(locale, 'searchAccountsAuthorsModelsOrTags')}
          aria-label={translate(locale, 'searchListeningRecords')}
        />
      </div>

      <ArchiveFilters
        locale={locale}
        filters={[
          [query.trim(), () => setQuery('')],
          [history && translate(locale, 'historyMode'), () => setHistory(false)],
          [
            projectId !== 'all' && projectName(projects, projectId as StableId, locale),
            () => setProjectId('all'),
          ],
          [tag !== 'all' && tag, () => setTag('all')],
          [
            dateRole !== 'listened' && dateRoleLabel(dateRole, locale),
            () => setDateRole('listened'),
          ],
          [dateFrom && translate(locale, 'from') + ' ' + dateFrom, () => setDateFrom('')],
          [dateTo && translate(locale, 'to') + ' ' + dateTo, () => setDateTo('')],
          [actorKind !== 'all' && actorKindLabel(actorKind, locale), () => setActorKind('all')],
          [
            authorship !== 'all' && authorshipFilterLabel(authorship, locale),
            () => setAuthorship('all'),
          ],
        ]}
        clear={clearFilters}
      >
        <div
          className="filter-band"
          role="group"
          aria-label={translate(locale, 'listeningFilters')}
        >
          <div
            className="segmented-control"
            role="group"
            aria-label={translate(locale, 'authorship')}
          >
            {(['all', 'human', 'agentic'] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-selected={authorship === value}
                aria-pressed={authorship === value}
                onClick={() => setAuthorship(value)}
              >
                {authorshipFilterLabel(value, locale)}
              </button>
            ))}
          </div>
          <div className="select-filters">
            <label>
              <span className="sr-only">{translate(locale, 'exactActorKind')}</span>
              <select
                value={actorKind}
                onChange={(event) => setActorKind(event.target.value as 'all' | ActorKind)}
              >
                <option value="all">{translate(locale, 'allActorKinds')}</option>
                {(['human', 'collective', 'agent', 'hybrid'] as const).map((value) => (
                  <option key={value} value={value}>
                    {actorKindLabel(value, locale)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{translate(locale, 'project')}</span>
              <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                <option value="all">{translate(locale, 'allProjects')}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {projectName(projects, project.id, locale)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{translate(locale, 'tag')}</span>
              <select value={tag} onChange={(event) => setTag(event.target.value)}>
                <option value="all">{translate(locale, 'allTags')}</option>
                {tags.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="sr-only">{translate(locale, 'dateRole')}</span>
              <select
                value={dateRole}
                onChange={(event) => setDateRole(event.target.value as ListeningDateRole)}
              >
                <option value="listened">{translate(locale, 'listeningDate')}</option>
                <option value="created">{translate(locale, 'creationDate')}</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span>{translate(locale, 'from')}</span>
            <input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(event) => setDateFrom(event.target.value)}
            />
          </label>
          <label className="field">
            <span>{translate(locale, 'to')}</span>
            <input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(event) => setDateTo(event.target.value)}
            />
          </label>
        </div>
      </ArchiveFilters>
      <div className="item-table-wrap">
        <table className="item-table">
          <thead>
            <tr>
              <th>{translate(locale, 'record')}</th>
              <th>{translate(locale, 'exactOrigin')}</th>
              <th>{translate(locale, 'provenance')}</th>
              <th>{translate(locale, 'tags')}</th>
              <th>{dateRoleLabel(dateRole, locale)}</th>
              <th>{translate(locale, 'project')}</th>
              <th scope="col">
                <span className="sr-only">{translate(locale, 'actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleEntries.map(({ item, record, tags: entryTags }) => (
              <ListeningRow
                key={record.id}
                item={item}
                record={record}
                entryTags={entryTags}
                author={userNames.get(record.authorIdentityId) ?? record.authorIdentityId}
                projectLabel={projectName(projects, item.projectId, locale)}
                dateRole={dateRole}
                locale={locale}
                onOpenItem={openRow}
              />
            ))}
          </tbody>
        </table>

        {filteredEntries.length > visibleEntries.length && (
          <div className="empty-state">
            <button
              className="button button--quiet"
              type="button"
              onClick={() => setVisibleLimit((current) => current + LISTENING_PAGE_SIZE)}
            >
              {translate(locale, 'showMoreVisibleEntrieCountOfFilteredEntrieCount', {
                visibleEntrieCount: visibleEntries.length,
                filteredEntrieCount: filteredEntries.length,
              })}
            </button>
          </div>
        )}

        {filteredEntries.length === 0 && (
          <div className="empty-state">
            <Headphones aria-hidden="true" />
            <p>{translate(locale, 'noListeningRecordsMatchTheseFilters')}</p>
          </div>
        )}
      </div>

      <footer className="library-status">
        <span>
          {filteredEntries.length} {translate(locale, 'resultsCount')}
        </span>
        <i>·</i>
        <span>
          {entries.length} {translate(locale, 'currentCanonicalRecords')}
        </span>
        <i>·</i>
        <span>{translate(locale, 'itemAndAnnotationTags')}</span>
      </footer>
    </section>
  )
}

function listeningTags(item: Item, record: ListeningRecord): string[] {
  return [
    ...new Set([...item.tags, ...record.annotations.flatMap((annotation) => annotation.tags)]),
  ].sort((left, right) => left.localeCompare(right))
}

function matchesAuthorship(record: ListeningRecord, filter: ListeningAuthorshipFilter): boolean {
  if (filter === 'all') return true
  const value = listeningRecordAuthorship(record)
  return filter === 'human' ? value === 'human' : value === 'machine'
}

const AUTHORSHIP_FILTER_KEYS: Record<ListeningAuthorshipFilter, MessageKey> = {
  all: 'authorshipFilterAll',
  human: 'authorshipFilterHuman',
  agentic: 'authorshipFilterAgentic',
}

function authorshipFilterLabel(value: ListeningAuthorshipFilter, locale: Locale): string {
  return translate(locale, AUTHORSHIP_FILTER_KEYS[value])
}

function authorshipLabel(record: ListeningRecord, locale: Locale): string {
  const human = listeningRecordAuthorship(record) === 'human'
  return translate(locale, human ? 'humanAuthored' : 'machineAuthored')
}

function provenanceLabel(record: ListeningRecord, locale: Locale): string {
  const provenance = record.agentProvenance
  if (!provenance) {
    return listeningRecordAuthorship(record) === 'human'
      ? translate(locale, 'localHumanRecord')
      : translate(locale, 'machineProvenanceUnavailable')
  }
  return [
    `${provenance.model} ${provenance.modelVersion}`,
    provenance.providerOrRuntime,
    provenance.harness,
  ].join(' · ')
}

function recordDate(record: ListeningRecord, role: ListeningDateRole): string | undefined {
  if (role === 'created') return record.createdAt
  return record.listenedAt?.utc ?? record.listenedAt?.local
}

function dateRoleLabel(role: ListeningDateRole, locale: Locale): string {
  return translate(locale, role === 'listened' ? 'dateRoleListened' : 'dateRoleCreated')
}

interface ListeningRowProps {
  item: Item
  record: ListeningRecord
  entryTags: string[]
  author: string
  projectLabel: string
  dateRole: ListeningDateRole
  locale: Locale
  onOpenItem: (id: StableId) => void
}

/** One listening record row; it re-renders only when its own record or labels change. */
const ListeningRow = memo(function ListeningRow({
  item,
  record,
  entryTags,
  author,
  projectLabel,
  dateRole,
  locale,
  onOpenItem,
}: ListeningRowProps) {
  return (
    <tr>
      <td className="title-cell" data-label={translate(locale, 'record')}>
        <button type="button" data-archive-open={record.id} onClick={() => onOpenItem(item.id)}>
          <strong>{record.title || item.title}</strong>
          <span className="listening-only-preview">“{record.body}”</span>
        </button>
      </td>
      <td data-label={translate(locale, 'exactOrigin')}>
        <strong>{actorKindLabel(record.actorKind, locale)}</strong>
        <br />
        <small>{authorshipLabel(record, locale)}</small>
      </td>
      <td data-label={translate(locale, 'provenance')}>
        <strong>{author}</strong>
        <br />
        <small>{provenanceLabel(record, locale)}</small>
      </td>
      <td data-label={translate(locale, 'tags')}>
        {entryTags.length ? entryTags.join(' · ') : '—'}
      </td>
      <td data-label={dateRoleLabel(dateRole, locale)}>
        {formatDate(recordDate(record, dateRole), locale, true)}
      </td>
      <td data-label={translate(locale, 'project')}>{projectLabel}</td>
      <td>
        <button
          className="text-button"
          type="button"
          data-archive-open={'open-' + record.id}
          onClick={() => onOpenItem(item.id)}
        >
          {translate(locale, 'libraryOpenItem')}
        </button>
      </td>
    </tr>
  )
})
