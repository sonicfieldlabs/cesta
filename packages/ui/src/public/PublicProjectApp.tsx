import { publicPlaceLabel } from './placeLabel.js'
import { ChevronLeft, ChevronRight, Download, Search, Volume2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parseLocale, type Locale, type StableId } from '@cesta/domain'
import type { PublicProjectProjection, PublicItemProjection } from '@cesta/export'
import { PublicPlayer } from './PublicPlayer.js'
import { PublicProjectMap } from './PublicProjectMap.js'
import { getLocalizedText, translate } from '@cesta/i18n'

const PAGE_SIZE = 50

interface PublicProjectPage {
  project: PublicProjectProjection
  items: PublicItemProjection[]
}

export interface PublicProjectAppProps {
  projectId: StableId
  apiBaseUrl?: string
}

export function PublicProjectApp({ projectId, apiBaseUrl = '/api/v1' }: PublicProjectAppProps) {
  const [attempt, retry] = useState(0)
  const [allTags, setAllTags] = useState(false)
  const [result, setResult] = useState<{
    endpoint: string
    page?: PublicProjectPage
    error?: 'publicMissing' | 'publicLoadFailure'
  }>()
  const [selectedId, setSelectedId] = useState<StableId>()
  const [languageChoice, setLanguageChoice] = useState<{ endpoint: string; locale: Locale }>()
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [requestedCount, setRequestedCount] = useState(PAGE_SIZE)
  const list = useRef<HTMLDivElement>(null)
  const focusAfterLoad = useRef<number | null>(null)
  const apiRoot = apiBaseUrl.replace(/\/$/, '')
  const endpoint = `${apiRoot}/public/projects/${encodeURIComponent(projectId)}`

  useEffect(() => {
    const controller = new AbortController()
    void fetch(endpoint, { signal: controller.signal, headers: { accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw response.status
        return response.json() as Promise<{ data: PublicProjectPage }>
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return
        setResult({ endpoint, page: data })
        setSelectedId(data.items[0]?.id)
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setResult({
            endpoint,
            error: [400, 403, 404, 410].some((status) => caught === status)
              ? 'publicMissing'
              : 'publicLoadFailure',
          })
        }
      })
    return () => controller.abort()
  }, [endpoint, attempt])

  const page = result?.endpoint === endpoint ? result.page : undefined
  const error = result?.endpoint === endpoint ? result.error : undefined

  const locale =
    (languageChoice?.endpoint === endpoint ? languageChoice.locale : undefined) ??
    page?.project.defaultLanguage ??
    parseLocale(globalThis.navigator?.language?.split('-')[0])
  const heading =
    (page && getLocalizedText(page.project.title, locale)) ||
    translate(locale, 'publicListeningArchive')
  useLayoutEffect(() => {
    document.documentElement.lang = locale
    document.title = `${heading} · Cesta`
  }, [heading, locale])

  const availableTags = useMemo(() => {
    if (!page) return []
    return [...new Set(page.items.flatMap((item) => item.tags))].sort((a, b) => a.localeCompare(b))
  }, [page])

  const filteredItems = useMemo(() => {
    if (!page) return []
    const q = searchQuery.trim().toLocaleLowerCase()
    return page.items.filter((item) => {
      if (selectedTag && !item.tags.includes(selectedTag)) return false
      if (!q) return true
      const searchable = [
        item.title,
        item.summary,
        ...item.tags,
        ...item.locations.map((loc) => publicPlaceLabel(loc, locale)),
        ...item.listeningRecords.flatMap((record) => [record.title, record.body]),
      ]
        .join(' ')
        .toLocaleLowerCase()
      return searchable.includes(q)
    })
  }, [page, searchQuery, selectedTag, locale])

  const selectedIndex = Math.max(
    0,
    filteredItems.findIndex((item) => item.id === selectedId),
  )
  const selected = filteredItems[selectedIndex]
  const visibleCount = Math.max(
    requestedCount,
    (Math.floor(selectedIndex / PAGE_SIZE) + 1) * PAGE_SIZE,
  )

  useLayoutEffect(() => {
    // Scroll only the catalogue. The map, search or transport keeps keyboard focus.
    const container = list.current
    const row = container?.querySelector('[aria-current="true"]')
    if (!container || !row) return
    const bounds = container.getBoundingClientRect()
    const { top, bottom } = row.getBoundingClientRect()
    if (top < bounds.top) container.scrollTop += top - bounds.top
    else if (bottom > bounds.bottom) container.scrollTop += bottom - bounds.bottom
  }, [selected, selectedIndex, locale])

  useLayoutEffect(() => {
    if (focusAfterLoad.current === null) return
    list.current?.querySelectorAll('button')[focusAfterLoad.current]?.focus()
    focusAfterLoad.current = null
  }, [requestedCount])

  if (error)
    return (
      <main className="public-project public-project--message" lang={locale}>
        <h1>{heading}</h1>
        <p role="alert">{translate(locale, error)}</p>
        {error === 'publicLoadFailure' && (
          <button
            className="button"
            type="button"
            onClick={() => {
              setResult(undefined)
              retry((n) => n + 1)
            }}
          >
            {translate(locale, 'retry')}
          </button>
        )}
      </main>
    )
  if (!page)
    return (
      <main className="public-project public-project--message" lang={locale}>
        <h1>{heading}</h1>
        <p role="status">{translate(locale, 'openingPublicProject')}</p>
      </main>
    )

  const description = getLocalizedText(page.project.description ?? {}, locale)
  const downloadBase = endpoint
  const isFiltered = Boolean(searchQuery.trim() || selectedTag)

  function stepSelection(delta: -1 | 1) {
    if (filteredItems.length <= 1) return
    const nextIndex = (selectedIndex + delta + filteredItems.length) % filteredItems.length
    const nextItem = filteredItems[nextIndex]
    if (nextItem) setSelectedId(nextItem.id)
  }

  return (
    <main className="public-project" lang={locale}>
      <header className="public-project__header">
        <span className="wordmark">Cesta</span>
        <div>
          <span className="public-kicker">{translate(locale, 'publicListeningArchive')}</span>
          <h1>{heading}</h1>
          {description && <p>{description}</p>}
          <div className="public-locale-switch" role="group" aria-label="Language / Idioma">
            <button
              type="button"
              lang="en"
              aria-pressed={locale === 'en'}
              onClick={() => setLanguageChoice({ endpoint, locale: 'en' })}
            >
              English
            </button>
            <button
              type="button"
              lang="es"
              aria-pressed={locale === 'es'}
              onClick={() => setLanguageChoice({ endpoint, locale: 'es' })}
            >
              Español
            </button>
          </div>
        </div>
        <a className="button button--quiet" href={`${downloadBase}/dataset.zip`}>
          <Download aria-hidden="true" /> {translate(locale, 'downloadDataset')}
        </a>
      </header>
      <div className="public-project__layout">
        <PublicProjectMap
          items={filteredItems}
          selectedItemId={selected?.id}
          onSelect={setSelectedId}
          locale={locale}
        />
        <aside
          className="public-project__catalog"
          aria-label={translate(locale, 'publishedRecordings')}
        >
          {(page.items.length > 1 || availableTags.length > 0) && (
            <div className="public-project__filters">
              <label className="public-project__search">
                <Search aria-hidden="true" />
                <span className="sr-only">{translate(locale, 'filterPublishedRecordings')}</span>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={translate(locale, 'filterRecordingsPlacesOrTags')}
                />
              </label>
              {availableTags.length > 0 && (
                <div className="public-project__tags">
                  {availableTags.slice(0, allTags ? undefined : 12).map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={selectedTag === tag}
                      className={`public-tag-chip ${selectedTag === tag ? 'is-active' : ''}`}
                      onClick={() => setSelectedTag((current) => (current === tag ? null : tag))}
                    >
                      #{tag}
                    </button>
                  ))}
                  {!allTags && availableTags.length > 12 && (
                    <button type="button" className="text-button" onClick={() => setAllTags(true)}>
                      {translate(locale, 'publicAllTags')} ({availableTags.length})
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="public-project__nav-row">
            <p className="public-project__count" role="status">
              {page.items.length === 1
                ? translate(
                    locale,
                    filteredItems.length ? 'publicSingleItem' : 'publicSingleFiltered',
                  )
                : isFiltered
                  ? translate(locale, 'filteredItemCountOfItemCountPublishedRecordings', {
                      filteredItemCount: filteredItems.length,
                      itemCount: page.items.length,
                    })
                  : translate(locale, 'itemCountPublishedRecordings', {
                      itemCount: page.items.length,
                    })}
            </p>
            {filteredItems.length > 1 && (
              <div className="public-project__nav-buttons">
                <button
                  className="icon-button"
                  type="button"
                  aria-label={translate(locale, 'previousRecording')}
                  onClick={() => stepSelection(-1)}
                >
                  <ChevronLeft aria-hidden="true" />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={translate(locale, 'nextRecording')}
                  onClick={() => stepSelection(1)}
                >
                  <ChevronRight aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
          <div className="public-project__list" ref={list}>
            {filteredItems.slice(0, visibleCount).map((item) => (
              <button
                key={item.id}
                type="button"
                data-selected={item.id === selected?.id}
                aria-current={item.id === selected?.id ? 'true' : undefined}
                onClick={() => setSelectedId(item.id)}
              >
                <Volume2 aria-hidden="true" />
                <span>
                  <strong>{item.title}</strong>
                  <small>
                    {item.locations[0]
                      ? publicPlaceLabel(item.locations[0], locale)
                      : translate(locale, 'locationWithheld')}
                  </small>
                </span>
              </button>
            ))}
            {filteredItems.length > visibleCount && (
              <button
                type="button"
                className="button button--quiet"
                onClick={() => {
                  focusAfterLoad.current = visibleCount
                  setRequestedCount(visibleCount + PAGE_SIZE)
                }}
              >
                {translate(locale, 'showMoreVisibleItemCountOfFilteredItemCount', {
                  visibleItemCount: Math.min(visibleCount, filteredItems.length),
                  filteredItemCount: filteredItems.length,
                })}
              </button>
            )}
            {filteredItems.length === 0 && (
              <p className="public-player__unavailable">
                {translate(locale, 'noPublishedRecordingsMatchThisFilter')}
              </p>
            )}
          </div>
          {selected && (
            <PublicPlayer
              key={`${endpoint}:${selected.id}`}
              item={selected}
              locale={locale}
              assetUrl={(assetId) =>
                `${apiRoot}/public/assets/${encodeURIComponent(assetId)}/content`
              }
              attachmentUrl={(attachmentId) =>
                `${apiRoot}/public/attachments/${encodeURIComponent(attachmentId)}/content`
              }
            />
          )}
        </aside>
      </div>
      <footer className="public-project__footer">
        {translate(locale, 'publicationGeometryAndListeningDerivativesOnly')}
      </footer>
    </main>
  )
}
