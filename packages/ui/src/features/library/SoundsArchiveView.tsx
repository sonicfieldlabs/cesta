import { useListField, useListPosition } from '../../components/archiveListState.js'
import { ArchiveFilters } from '../../components/ArchiveFilters.js'
import { currentListeningRecords } from '../../utils.js'
import { Check, Play, Search } from 'lucide-react'
import { memo, useMemo } from 'react'
import { isBrowserMediaUri, type MediaSources } from '@cesta/client'
import type { Activity, AudioAsset, Item, Locale, Project, StableId } from '@cesta/domain'
import { getLocalizedText, translate, type MessageKey } from '@cesta/i18n'
import { MediaSurface } from '../../components/MediaSurface.js'
import { useStableCallback } from '../../components/useStableCallback.js'
import {
  activityName,
  formatBytes,
  formatDate,
  formatDuration,
  localDateKey,
  preservedOriginalBytes,
  primaryAudioAsset,
  projectName,
} from '../../utils.js'

export type SoundDateRole = 'capture' | 'created' | 'updated'

export interface SoundsArchiveViewProps {
  items: Item[]
  projects: Project[]
  activities: Activity[]
  locale: Locale
  mediaBaseUrl?: string
  resolveMediaSources?: (item: Item, asset: AudioAsset) => MediaSources
  onOpenItem: (id: StableId) => void
  onPlayInMiniPlayer?: (item: Item, queueItems: Item[]) => void
}

const SOUNDS_PAGE_SIZE = 40

export function SoundsArchiveView({
  items,
  projects,
  activities,
  locale,
  resolveMediaSources,
  onOpenItem,
  onPlayInMiniPlayer,
}: SoundsArchiveViewProps) {
  const soundItems = useMemo(() => items.filter((item) => item.audioAssets.length > 0), [items])
  const position = useListPosition<HTMLDivElement>()
  const [history, setHistory] = useListField('history', false)
  const [query, setQuery] = useListField('query', '')
  const [projectId, setProjectId] = useListField('projectId', 'all')
  const [tag, setTag] = useListField('tag', 'all')
  const [dateRole, setDateRole] = useListField<SoundDateRole>('dateRole', 'capture')
  const [dateFrom, setDateFrom] = useListField('dateFrom', '')
  const [dateTo, setDateTo] = useListField('dateTo', '')
  const [selectedId, setSelectedId] = useListField<StableId | undefined>(
    'selectedId',
    () => soundItems[0]?.id,
  )
  const [visibleLimit, setVisibleLimit] = useListField('visibleLimit', SOUNDS_PAGE_SIZE)
  const openRow = useStableCallback(onOpenItem)

  const tags = useMemo(
    () =>
      [...new Set(soundItems.flatMap((item) => item.tags))].sort((left, right) =>
        left.localeCompare(right),
      ),
    [soundItems],
  )

  const filteredItems = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase()
    return soundItems.filter((item) => {
      const searchable = [
        item.title,
        item.summary,
        ...item.tags,
        ...item.audioAssets.map((asset) => asset.originalFilename),
        ...currentListeningRecords(item, history).flatMap((record) => [record.title, record.body]),
      ]
        .join(' ')
        .toLocaleLowerCase()
      if (normalizedQuery && !searchable.includes(normalizedQuery)) return false
      if (projectId !== 'all' && item.projectId !== projectId) return false
      if (tag !== 'all' && !item.tags.includes(tag)) return false

      const date = localDateKey(soundDate(item, dateRole))
      if (dateFrom && (!date || date < dateFrom)) return false
      if (dateTo && (!date || date > dateTo)) return false
      return true
    })
  }, [history, dateFrom, dateRole, dateTo, projectId, query, soundItems, tag])

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit],
  )
  const selected = filteredItems.find((item) => item.id === selectedId) ?? filteredItems[0]
  const selectedAsset = selected ? primaryAudioAsset(selected) : undefined
  const selectedSources =
    selected && selectedAsset ? resolveMediaSources?.(selected, selectedAsset) : undefined
  const originalBytes = preservedOriginalBytes(soundItems)

  function clearFilters() {
    setHistory(false)
    setQuery('')
    setProjectId('all')
    setTag('all')
    setDateRole('capture')
    setDateFrom('')
    setDateTo('')
  }

  return (
    <div {...position} className="library-layout sounds-archive-page">
      <section className="library-panel">
        <header className="page-heading library-heading">
          <div>
            <span className="eyebrow">{translate(locale, 'archive')}</span>
            <h1>{translate(locale, 'sounds')}</h1>
            <p>{translate(locale, 'recordingsAndMixedItemsPreservedOriginals')}</p>
          </div>
          <div className="heading-actions">
            <span>
              {soundItems.length} {translate(locale, 'itemsWithAudio')}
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
            placeholder={translate(locale, 'searchSoundsFilesOrTags')}
            aria-label={translate(locale, 'searchSoundsArchive')}
          />
        </div>

        <ArchiveFilters
          locale={locale}
          filters={[
            [query.trim(), () => setQuery('')],
            [history && translate(locale, 'historyMode'), () => setHistory(false)],
            [
              projectId !== 'all' &&
                (getLocalizedText(projects.find((p) => p.id === projectId)?.title ?? {}, locale) ||
                  projectId),
              () => setProjectId('all'),
            ],
            [tag !== 'all' && tag, () => setTag('all')],
            [
              dateRole !== 'capture' && dateRoleLabel(dateRole, locale),
              () => setDateRole('capture'),
            ],
            [dateFrom && translate(locale, 'from') + ' ' + dateFrom, () => setDateFrom('')],
            [dateTo && translate(locale, 'to') + ' ' + dateTo, () => setDateTo('')],
          ]}
          clear={clearFilters}
        >
          <div className="filter-band" role="group" aria-label={translate(locale, 'soundFilters')}>
            <div className="select-filters">
              <label>
                <span className="sr-only">{translate(locale, 'project')}</span>
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                  <option value="all">{translate(locale, 'allProjects')}</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {getLocalizedText(project.title, locale)}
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
                  onChange={(event) => setDateRole(event.target.value as SoundDateRole)}
                >
                  <option value="capture">{translate(locale, 'captureDate')}</option>
                  <option value="created">{translate(locale, 'createdDate')}</option>
                  <option value="updated">{translate(locale, 'updatedDate')}</option>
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
                <th scope="col">
                  <span className="sr-only">{translate(locale, 'selected')}</span>
                </th>
                <th>{translate(locale, 'sound')}</th>
                <th>{translate(locale, 'project')}</th>
                <th>{translate(locale, 'activity')}</th>
                <th>{dateRoleLabel(dateRole, locale)}</th>
                <th>{translate(locale, 'format')}</th>
                <th>{translate(locale, 'tags')}</th>
                <th scope="col">
                  <span className="sr-only">{translate(locale, 'actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <SoundRow
                  key={item.id}
                  item={item}
                  isSelected={selected?.id === item.id}
                  projectLabel={projectName(projects, item.projectId, locale)}
                  activityLabel={activityName(activities, item.activityId, locale)}
                  dateRole={dateRole}
                  locale={locale}
                  resolveMediaSources={resolveMediaSources}
                  onSelect={setSelectedId}
                  onOpenItem={openRow}
                />
              ))}
            </tbody>
          </table>

          {filteredItems.length > visibleItems.length && (
            <div className="empty-state">
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setVisibleLimit((current) => current + SOUNDS_PAGE_SIZE)}
              >
                {translate(locale, 'showMoreVisibleItemCountOfFilteredItemCount', {
                  visibleItemCount: visibleItems.length,
                  filteredItemCount: filteredItems.length,
                })}
              </button>
            </div>
          )}

          {filteredItems.length === 0 && (
            <div className="empty-state">
              <p>{translate(locale, 'noSoundsMatchTheseFilters')}</p>
            </div>
          )}
        </div>

        <footer className="library-status">
          <span>
            {filteredItems.length} {translate(locale, 'resultsCount')}
          </span>
          <i>·</i>
          <span>
            {soundItems.length} {translate(locale, 'librarySoundItems')}
          </span>
          <i>·</i>
          <span>
            {formatBytes(originalBytes, locale)} {translate(locale, 'inPreservedOriginals')}
          </span>
        </footer>
      </section>

      {selected && selectedAsset && (
        <aside
          className="library-inspector"
          aria-label={`${selected.title} ${translate(locale, 'inspectorDetails')}`}
        >
          <div className="inspector-scroll">
            <div className="inspector-title-row">
              <div>
                <span className="eyebrow">{translate(locale, 'soundSource')}</span>
                <h2>{selected.title}</h2>
                <div className="inspector-primary-actions">
                  <button
                    className="button button--primary"
                    type="button"
                    data-archive-open={'inspector-' + selected.id}
                    data-archive-item={selected.id}
                    onClick={() => onOpenItem(selected.id)}
                  >
                    {translate(locale, 'libraryOpenItem')}
                  </button>
                  {onPlayInMiniPlayer && (
                    <button
                      className="button button--quiet"
                      type="button"
                      onClick={() => onPlayInMiniPlayer(selected, filteredItems)}
                    >
                      <Play aria-hidden="true" /> {translate(locale, 'queueAndPlay')}
                    </button>
                  )}
                </div>
              </div>
            </div>
            <MediaSurface
              key={selectedAsset.id}
              asset={selectedAsset}
              locale={locale}
              sources={selectedSources}
              compact
            />
            <p className="inspector-summary">
              {selected.summary || selectedAsset.originalFilename}
            </p>
            <dl className="context-list">
              <div>
                <dt>{translate(locale, 'originalFile')}</dt>
                <dd>{selectedAsset.originalFilename}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'project')}</dt>
                <dd>{projectName(projects, selected.projectId, locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'activity')}</dt>
                <dd>{activityName(activities, selected.activityId, locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'duration')}</dt>
                <dd>{formatDuration(selectedAsset.durationMs)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'originalSize')}</dt>
                <dd>{formatBytes(selectedAsset.fileSizeBytes, locale)}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'libraryAudioAssets')}</dt>
                <dd>{selected.audioAssets.length}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'listeningRecords')}</dt>
                <dd>{currentListeningRecords(selected, history).length}</dd>
              </div>
              <div>
                <dt>{translate(locale, 'tags')}</dt>
                <dd>{selected.tags.length ? selected.tags.join(' · ') : '—'}</dd>
              </div>
            </dl>
          </div>
        </aside>
      )}
    </div>
  )
}

function soundDate(item: Item, role: SoundDateRole): string | undefined {
  if (role === 'created') return item.createdAt
  if (role === 'updated') return item.updatedAt
  const event = item.captureEvents[0]?.startedAt
  const embedded = primaryAudioAsset(item)?.embeddedCreatedAt
  return event?.utc ?? event?.local ?? embedded?.utc ?? embedded?.local
}

const SOUND_DATE_ROLE_KEYS: Record<SoundDateRole, MessageKey> = {
  capture: 'soundDateRoleCapture',
  created: 'soundDateRoleCreated',
  updated: 'soundDateRoleUpdated',
}

function dateRoleLabel(role: SoundDateRole, locale: Locale): string {
  return translate(locale, SOUND_DATE_ROLE_KEYS[role])
}

function assetFormat(asset: AudioAsset): string {
  const format = (
    asset.container ??
    asset.mimeType.split('/').at(-1) ??
    'audio'
  ).toLocaleUpperCase()
  const sampleRate = asset.sampleRateHz
    ? `${Math.round(asset.sampleRateHz / 100) / 10} kHz`
    : undefined
  return [format, sampleRate].filter(Boolean).join(' · ')
}

interface SoundRowProps {
  item: Item
  isSelected: boolean
  projectLabel: string
  activityLabel: string
  dateRole: SoundDateRole
  locale: Locale
  resolveMediaSources: SoundsArchiveViewProps['resolveMediaSources']
  onSelect: (id: StableId) => void
  onOpenItem: (id: StableId) => void
}

/** One sound row; it re-renders only when its own Item, labels or selection change. */
const SoundRow = memo(function SoundRow({
  item,
  isSelected,
  projectLabel,
  activityLabel,
  dateRole,
  locale,
  resolveMediaSources,
  onSelect,
  onOpenItem,
}: SoundRowProps) {
  const asset = primaryAudioAsset(item)
  const media =
    asset && !isBrowserMediaUri(asset.storageUri, asset.id)
      ? resolveMediaSources?.(item, asset)
      : undefined
  const waveformUrl = media?.waveformUrl ?? undefined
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
          {waveformUrl ? (
            <img className="row-visual" src={waveformUrl} alt="" />
          ) : (
            <span className="listening-only-preview">
              {asset?.originalFilename ?? translate(locale, 'audioUnavailable')}
            </span>
          )}
        </button>
      </td>
      <td data-label={translate(locale, 'project')}>{projectLabel}</td>
      <td data-label={translate(locale, 'activity')}>{activityLabel}</td>
      <td data-label={dateRoleLabel(dateRole, locale)}>
        {formatDate(soundDate(item, dateRole), locale, true)}
      </td>
      <td data-label={translate(locale, 'format')}>{asset ? assetFormat(asset) : '—'}</td>
      <td data-label={translate(locale, 'tags')}>
        {item.tags.length ? item.tags.join(' · ') : '—'}
      </td>
      <td>
        <button
          className="text-button"
          type="button"
          data-archive-open={item.id}
          data-archive-item={item.id}
          onClick={() => onOpenItem(item.id)}
        >
          {translate(locale, 'attachmentOpen')}
        </button>
      </td>
    </tr>
  )
})
