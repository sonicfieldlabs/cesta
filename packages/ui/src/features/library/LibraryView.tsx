import { useListField, useListPosition } from '../../components/archiveListState.js'
import { orderLibrary, createTextFilter } from './archiveIndex.js'
import { TabList, TabPanels } from '../../components/Tabs.js'
import { ArchiveFilters } from '../../components/ArchiveFilters.js'
import { currentListeningRecords } from '../../utils.js'
import { Check, ChevronDown, Play, Search, Upload, AudioLines } from 'lucide-react'
import { memo, useId, useMemo, useRef } from 'react'
import {
  deriveItemKind,
  type Item,
  type ItemStatus,
  type StableId,
  type Visibility,
} from '@cesta/domain'
import { isBrowserMediaUri, type MediaSources } from '@cesta/client'
import { translate } from '@cesta/i18n'
import { MediaSurface } from '../../components/MediaSurface.js'
import { StatusLabel } from '../../components/StatusLabel.js'
import { useStableCallback } from '../../components/useStableCallback.js'
import type { ArchiveContext } from '../../types.js'
import {
  activityName,
  formatDate,
  itemEventDate,
  primaryAudioAsset,
  primaryPlace,
  projectName,
} from '../../utils.js'

interface LibraryViewProps extends ArchiveContext {
  libraryMode?: 'native' | 'preview'
  items: Item[]
  selectedId?: StableId
  mediaBaseUrl?: string
  onSelect: (id: StableId) => void
  onOpen: (id: StableId) => void
  onNewItem: () => void
  onImport: (file: File) => Promise<void>
  onImportAudio?: () => void
  onExport: (item: Item) => void
  onPlayInMiniPlayer?: (item: Item, queueItems: Item[]) => void
  resolveMediaSources?: (item: Item, asset: Item['audioAssets'][number]) => MediaSources
}

type KindFilter = 'all' | 'recording' | 'listening' | 'media' | 'mixed'
const PAGE_SIZE = 50

export function LibraryView({
  items,
  libraryMode,
  selectedId,
  projects,
  activities,
  locale,
  mediaBaseUrl,
  onSelect,
  onOpen,
  onNewItem,
  onImport,
  onImportAudio,
  onExport,
  onPlayInMiniPlayer,
  resolveMediaSources,
}: LibraryViewProps) {
  const position = useListPosition<HTMLDivElement>()
  const [history, setHistory] = useListField('history', false)
  const [query, setQuery] = useListField('query', '')
  const [kind, setKind] = useListField<KindFilter>('kind', 'all')
  const [projectId, setProjectId] = useListField('projectId', 'all')
  const [activityId, setActivityId] = useListField('activityId', 'all')
  const [status, setStatus] = useListField<'all' | ItemStatus>('status', 'all')
  const [visibility, setVisibility] = useListField<'all' | Visibility>('visibility', 'all')
  const [pageChoice, setPageChoice] = useListField<{ page: number; key: string } | undefined>(
    'pageChoice',
    undefined,
  )
  const importRef = useRef<HTMLInputElement>(null)
  const selectRow = useStableCallback(onSelect)
  const exportRow = useStableCallback(onExport)

  const ordered = useMemo(() => orderLibrary(items), [items])
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchesText = useMemo(() => createTextFilter(ordered, history), [ordered, history])
  const filteredItems = useMemo(
    () =>
      ordered.filter((item, index) => {
        if (normalizedQuery && !matchesText(index, normalizedQuery)) return false
        if (kind !== 'all' && deriveItemKind(item) !== kind) return false
        if (projectId !== 'all' && item.projectId !== projectId) return false
        if (activityId !== 'all' && item.activityId !== activityId) return false
        if (status !== 'all' && item.status !== status) return false
        if (visibility !== 'all' && item.visibility !== visibility) return false
        return true
      }),
    [ordered, matchesText, normalizedQuery, activityId, kind, projectId, status, visibility],
  )

  const pageCount = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))
  const selectedIndex = filteredItems.findIndex((item) => item.id === selectedId)
  const selectionPage = selectedIndex >= 0 ? Math.floor(selectedIndex / PAGE_SIZE) : 0
  const pageKey = [
    history,
    query,
    kind,
    projectId,
    activityId,
    status,
    visibility,
    selectedId,
  ].join('\0')
  const visiblePage =
    pageChoice?.key === pageKey ? Math.min(pageChoice.page, pageCount - 1) : selectionPage
  const pageStart = visiblePage * PAGE_SIZE
  const visibleItems = filteredItems.slice(pageStart, pageStart + PAGE_SIZE)

  // Resolve the inspector item against the filtered list so it never shows a
  // record the active filters exclude.
  const selected = visibleItems.find((item) => item.id === selectedId) ?? visibleItems[0] ?? null

  function clearFilters() {
    setHistory(false)
    setQuery('')
    setKind('all')
    setProjectId('all')
    setActivityId('all')
    setStatus('all')
    setVisibility('all')
  }

  return (
    <div {...position} className="library-layout">
      <section className="library-panel">
        <header className="page-heading library-heading">
          <div>
            <h1>{translate(locale, 'library')}</h1>
            <p>{translate(locale, 'libraryDescription')}</p>
            <small>
              {translate(
                locale,
                libraryMode === 'native'
                  ? 'nativeLimits'
                  : libraryMode === 'preview'
                    ? 'previewLimits'
                    : 'browserLimits',
              )}
            </small>
          </div>
          <div className="heading-actions">
            <input
              ref={importRef}
              className="sr-only"
              type="file"
              accept="application/json,.json"
              aria-label={translate(locale, 'importSidecar')}
              onChange={async (event) => {
                const file = event.target.files?.[0]
                if (file) await onImport(file)
                event.target.value = ''
              }}
            />
            <button
              className="button button--quiet desktop-import"
              type="button"
              onClick={() => importRef.current?.click()}
            >
              <Upload aria-hidden="true" />
              {translate(locale, 'importSidecar')}
            </button>
            {onImportAudio && (
              <button className="button button--quiet" type="button" onClick={onImportAudio}>
                <AudioLines aria-hidden="true" />
                {translate(locale, 'importAudio')}
              </button>
            )}
            <button className="button button--primary" type="button" onClick={onNewItem}>
              {translate(locale, 'newItem')}
              <span className="button-plus">+</span>
            </button>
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
            placeholder={translate(locale, 'searchPlaceholder')}
            aria-label={translate(locale, 'searchPlaceholder')}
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
            [kind !== 'all' && translate(locale, kind), () => setKind('all')],
            [
              activityId !== 'all' && activityName(activities, activityId as StableId, locale),
              () => setActivityId('all'),
            ],
            [status !== 'all' && translate(locale, status), () => setStatus('all')],
            [visibility !== 'all' && translate(locale, visibility), () => setVisibility('all')],
          ]}
          clear={clearFilters}
        >
          <div className="filter-band">
            <div className="segmented-control" aria-label={translate(locale, 'composition')}>
              {(['all', 'recording', 'listening', 'media', 'mixed'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  data-selected={kind === value}
                  onClick={() => setKind(value)}
                >
                  {translate(locale, value)}
                </button>
              ))}
            </div>
            <div className="select-filters">
              <label>
                <span className="sr-only">{translate(locale, 'project')}</span>
                <select
                  value={projectId}
                  onChange={(event) => {
                    const nextProject = event.target.value
                    setProjectId(nextProject)
                    if (
                      nextProject !== 'all' &&
                      activityId !== 'all' &&
                      !activities.some(
                        (candidate) =>
                          candidate.id === activityId && candidate.projectId === nextProject,
                      )
                    ) {
                      setActivityId('all')
                    }
                  }}
                >
                  <option value="all">{translate(locale, 'allProjects')}</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {projectName(projects, project.id, locale)}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" />
              </label>
              <label>
                <span className="sr-only">{translate(locale, 'activity')}</span>
                <select value={activityId} onChange={(event) => setActivityId(event.target.value)}>
                  <option value="all">{translate(locale, 'allActivities')}</option>
                  {(projectId === 'all'
                    ? activities
                    : activities.filter((candidate) => candidate.projectId === projectId)
                  ).map((activity) => (
                    <option key={activity.id} value={activity.id}>
                      {activityName(activities, activity.id, locale)}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" />
              </label>
              <label>
                <span className="sr-only">{translate(locale, 'status')}</span>
                <select
                  value={status}
                  onChange={(event) => setStatus(event.target.value as 'all' | ItemStatus)}
                >
                  <option value="all">{translate(locale, 'allStatuses')}</option>
                  {(['draft', 'submitted', 'reviewed', 'published', 'archived'] as const).map(
                    (value) => (
                      <option key={value} value={value}>
                        {translate(locale, value)}
                      </option>
                    ),
                  )}
                </select>
                <ChevronDown aria-hidden="true" />
              </label>
              <label>
                <span className="sr-only">{translate(locale, 'visibility')}</span>
                <select
                  value={visibility}
                  onChange={(event) => setVisibility(event.target.value as 'all' | Visibility)}
                >
                  <option value="all">{translate(locale, 'allVisibility')}</option>
                  <option value="private">{translate(locale, 'private')}</option>
                  <option value="project">{translate(locale, 'project')}</option>
                  <option value="link">{translate(locale, 'link')}</option>
                  <option value="public">{translate(locale, 'public')}</option>
                  <option value="restricted">{translate(locale, 'restricted')}</option>
                </select>
                <ChevronDown aria-hidden="true" />
              </label>
            </div>
          </div>
        </ArchiveFilters>
        <div className="item-table-wrap">
          <table className="item-table">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">{translate(locale, 'selected')}</span>
                </th>
                <th>{translate(locale, 'title')}</th>
                <th>{translate(locale, 'place')}</th>
                <th>{translate(locale, 'activity')}</th>
                <th>{translate(locale, 'date')}</th>
                <th>{translate(locale, 'composition')}</th>
                <th>{translate(locale, 'status')}</th>
                <th scope="col">
                  <span className="sr-only">{translate(locale, 'actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <LibraryRow
                  history={history}
                  key={item.id}
                  item={item}
                  isSelected={selected?.id === item.id}
                  activityLabel={activityName(activities, item.activityId, locale)}
                  locale={locale}
                  resolveMediaSources={resolveMediaSources}
                  onSelect={selectRow}
                  onExport={exportRow}
                />
              ))}
            </tbody>
          </table>

          {filteredItems.length === 0 && (
            <div className="empty-state">
              <p>{translate(locale, 'noResults')}</p>
            </div>
          )}
        </div>

        <footer className="library-status">
          <span>
            {filteredItems.length} {translate(locale, 'items')}
          </span>
          <i>·</i>
          <span>
            {projects.length} {translate(locale, 'projectsCount')}
          </span>
          <i>·</i>
          <span>{translate(locale, 'savedLocally')}</span>
          <span className="page-count">
            {filteredItems.length === 0
              ? `0 ${translate(locale, 'resultsCount')}`
              : `${pageStart + 1}–${pageStart + visibleItems.length} ${translate(locale, 'of')} ${filteredItems.length}`}
          </span>
          {pageCount > 1 && (
            <div className="library-pagination">
              <button
                type="button"
                aria-label={translate(locale, 'previousPage')}
                disabled={visiblePage === 0}
                onClick={() => setPageChoice({ page: Math.max(0, visiblePage - 1), key: pageKey })}
              >
                ‹
              </button>
              <button
                type="button"
                aria-label={translate(locale, 'nextPage')}
                disabled={visiblePage >= pageCount - 1}
                onClick={() =>
                  setPageChoice({
                    page: Math.min(pageCount - 1, visiblePage + 1),
                    key: pageKey,
                  })
                }
              >
                ›
              </button>
            </div>
          )}
        </footer>
      </section>

      {selected && (
        <LibraryInspector
          history={history}
          item={selected}
          projects={projects}
          activities={activities}
          locale={locale}
          mediaBaseUrl={mediaBaseUrl}
          mediaSources={(() => {
            const primary = primaryAudioAsset(selected)
            return primary ? resolveMediaSources?.(selected, primary) : undefined
          })()}
          onOpen={() => {
            onSelect(selected.id)
            onOpen(selected.id)
          }}
          onExport={() => onExport(selected)}
          onPlayInMiniPlayer={
            onPlayInMiniPlayer ? () => onPlayInMiniPlayer(selected, filteredItems) : undefined
          }
        />
      )}
    </div>
  )
}

function LibraryInspector({
  history,
  item,
  projects,
  activities,
  locale,
  mediaBaseUrl,
  mediaSources,
  onOpen,
  onExport,
  onPlayInMiniPlayer,
}: {
  history: boolean
  item: Item
  projects: ArchiveContext['projects']
  activities: ArchiveContext['activities']
  locale: ArchiveContext['locale']
  mediaBaseUrl?: string
  mediaSources?: MediaSources
  onOpen: () => void
  onExport: () => void
  onPlayInMiniPlayer?: () => void
}) {
  const [tab, setTab] = useListField<'overview' | 'listening'>('tab', 'overview')
  const tabs = { id: useId(), value: tab, values: ['overview', 'listening'] as const }
  const asset = primaryAudioAsset(item)
  const note = currentListeningRecords(item, history)[0]?.body ?? item.summary
  const capturePlace = primaryPlace(item, 'capture')
  const listeningPlace = primaryPlace(item, 'listening')

  return (
    <aside
      className="library-inspector"
      aria-label={`${item.title} ${translate(locale, 'inspectorDetails')}`}
    >
      <div className="inspector-scroll">
        <div className="inspector-title-row">
          <div>
            <h2>{item.title}</h2>
            <div className="inspector-primary-actions">
              <button
                className="button button--primary"
                type="button"
                data-archive-open={item.id}
                onClick={onOpen}
              >
                {translate(locale, 'openItem')}
              </button>
              {asset && onPlayInMiniPlayer && (
                <button className="button button--quiet" type="button" onClick={onPlayInMiniPlayer}>
                  <Play aria-hidden="true" /> {translate(locale, 'queueAndPlay')}
                </button>
              )}
              <button className="text-button" type="button" onClick={onExport}>
                {translate(locale, 'export')}
              </button>
            </div>
          </div>
        </div>
        {asset ? (
          <MediaSurface
            key={asset.id}
            asset={asset}
            locale={locale}
            mediaBaseUrl={mediaBaseUrl}
            sources={mediaSources}
            compact
          />
        ) : (
          <div className="listening-only-inspector">
            <span>{translate(locale, 'listening')}</span>
            <p>{translate(locale, 'listeningStandalone')}</p>
          </div>
        )}

        <TabList
          {...tabs}
          className="inspector-tabs"
          label={translate(locale, 'inspectorDetails')}
          onChange={setTab}
        >
          {(value) => translate(locale, value)}
        </TabList>

        {tab === 'overview' ? (
          <TabPanels {...tabs}>
            <p className="inspector-summary">{note}</p>
            <dl className="context-list">
              <div>
                <dt>{translate(locale, 'capturePlace')}</dt>
                <dd>{capturePlace}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'listeningPlace')}</dt>
                <dd>{listeningPlace}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'activity')}</dt>
                <dd>{activityName(activities, item.activityId, locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'project')}</dt>
                <dd>{projectName(projects, item.projectId, locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'date')}</dt>
                <dd>{formatDate(itemEventDate(item), locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'visibility')}</dt>
                <dd>
                  {translate(locale, item.visibility === 'project' ? 'project' : item.visibility)}
                </dd>
              </div>
              <div>
                <dt>{translate(locale, 'rights')}</dt>
                <dd
                  className={
                    item.rights.consentStatus === 'granted' ||
                    item.rights.consentStatus === 'not_required'
                      ? undefined
                      : 'warning-text'
                  }
                >
                  {translate(
                    locale,
                    item.rights.consentStatus === 'granted'
                      ? 'granted'
                      : item.rights.consentStatus === 'not_required'
                        ? 'notRequired'
                        : item.rights.consentStatus === 'withdrawn'
                          ? 'withdrawn'
                          : item.rights.consentStatus === 'restricted'
                            ? 'restricted'
                            : 'reviewRequired',
                  )}
                </dd>
              </div>
            </dl>
          </TabPanels>
        ) : (
          <TabPanels {...tabs} className="inspector-listening-list">
            {currentListeningRecords(item, history).map((record, index) => (
              <article key={record.id}>
                <span>{index + 1}</span>
                <p>{record.body}</p>
              </article>
            ))}
          </TabPanels>
        )}
      </div>
    </aside>
  )
}

interface LibraryRowProps {
  history: boolean
  item: Item
  isSelected: boolean
  activityLabel: string
  locale: LibraryViewProps['locale']
  resolveMediaSources: LibraryViewProps['resolveMediaSources']
  onSelect: (id: StableId) => void
  onExport: (item: Item) => void
}

/** One archive row; it re-renders only when its own Item, label or selection changes. */
const LibraryRow = memo(function LibraryRow({
  history,
  item,
  isSelected,
  activityLabel,
  locale,
  resolveMediaSources,
  onSelect,
  onExport,
}: LibraryRowProps) {
  const itemKind = deriveItemKind(item) ?? 'draft'
  const originalAsset = primaryAudioAsset(item)
  const rowMedia =
    originalAsset && !isBrowserMediaUri(originalAsset.storageUri, originalAsset.id)
      ? resolveMediaSources?.(item, originalAsset)
      : undefined
  return (
    <tr data-selected={isSelected}>
      <td className="selection-cell">
        <button
          className="row-selector"
          type="button"
          aria-label={`${translate(locale, 'select')} ${item.title}`}
          aria-pressed={isSelected}
          onClick={() => onSelect(item.id)}
        >
          {isSelected && <Check aria-hidden="true" />}
        </button>
      </td>
      <td className="title-cell">
        <button type="button" onClick={() => onSelect(item.id)}>
          <strong>{item.title}</strong>
          {rowMedia?.waveformUrl ? (
            <img className="row-visual" src={rowMedia.waveformUrl} alt="" />
          ) : item.audioAssets.length > 0 ? (
            <span className="waveform-placeholder" aria-hidden="true" />
          ) : (
            <span className="listening-only-preview">
              “{currentListeningRecords(item, history)[0]?.body ?? item.summary}”
            </span>
          )}
        </button>
      </td>
      <td data-label={translate(locale, 'place')}>{primaryPlace(item)}</td>
      <td data-label={translate(locale, 'activity')}>{activityLabel}</td>
      <td data-label={translate(locale, 'date')}>
        {formatDate(itemEventDate(item), locale, true)}
      </td>
      <td data-label={translate(locale, 'composition')}>{translate(locale, itemKind)}</td>
      <td data-label={translate(locale, 'status')}>
        <StatusLabel status={item.status} locale={locale} />
      </td>
      <td>
        <button
          className="text-button row-export"
          type="button"
          aria-label={`${translate(locale, 'export')} ${item.title}`}
          onClick={() => onExport(item)}
        >
          {translate(locale, 'export')}
        </button>
      </td>
    </tr>
  )
})
