import { publicPlaceLabel } from './placeLabel.js'
import { FocusedAudio } from '../playback/FocusedAudio.js'
import { Check, Copy, Headphones, MapPin } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { DEFAULT_LICENSE, licenseLabel, type Locale } from '@cesta/domain'
import type { PublicItemProjection } from '@cesta/export'
import { translate } from '@cesta/i18n'

export interface PublicPlayerProps {
  item: PublicItemProjection
  assetUrl?: (assetId: string) => string
  locale?: Locale
}

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5] as const

export function PublicPlayer({
  item,
  locale = 'en',
  assetUrl = (assetId) => `/api/v1/public/assets/${encodeURIComponent(assetId)}/content`,
}: PublicPlayerProps) {
  const asset =
    item.audioAssets.find((candidate) => candidate.role === 'web_preview') ??
    item.audioAssets.find((candidate) => candidate.role === 'excerpt')
  const location = item.locations[0]
  // A missing or unreachable derivative must say so instead of rendering a
  // silently broken player.
  const [failedUrl, setFailedUrl] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [playbackRate, setPlaybackRate] = useState<number>(1)
  const [allNotes, showAllNotes] = useState(false)
  const [result, setResult] = useState<{ locale: Locale; state: 'copied' | 'blocked' }>()
  const credit = result?.locale === locale ? result.state : undefined
  const setCredit = (state: 'copied' | 'blocked') => setResult({ locale, state })
  const copiedCitation = credit === 'copied'
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const url = asset ? assetUrl(asset.id) : undefined
  const loadFailed = Boolean(url && failedUrl === url)

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate
    }
  }, [playbackRate, url, attempt])

  const year = (item.publishedAt ?? item.createdAt).slice(0, 4)
  const license = licenseLabel(item.rights.license ?? DEFAULT_LICENSE, locale)
  const placePart = location ? ` — ${publicPlaceLabel(location, locale)}` : ''
  const citation = `“${item.title}”${placePart} (${year}). ${license}. Cesta Archive.`
  async function copyCitation() {
    try {
      if (!navigator.clipboard?.writeText) {
        setCredit('blocked')
        return
      }
      await navigator.clipboard.writeText(citation)
      setCredit('copied')
    } catch {
      setCredit('blocked')
    }
  }

  return (
    <article
      className="public-player"
      aria-label={translate(locale, 'listenToTitle', { title: item.title })}
    >
      <div className="public-player__heading">
        <span className="public-kicker">
          <Headphones aria-hidden="true" /> {translate(locale, 'cestaRecording')}
        </span>
        <h2>{item.title}</h2>
        {item.summary && <p>{item.summary}</p>}
      </div>
      {url && !loadFailed ? (
        <>
          <FocusedAudio
            ref={audioRef}
            key={`${url}:${attempt}`}
            controls
            preload="metadata"
            src={url}
            onError={() => setFailedUrl(url)}
          >
            {translate(locale, 'yourBrowserDoesNotSupportAudio')}
          </FocusedAudio>
          <div className="public-player__controls-row">
            <div
              className="public-player__speed"
              role="group"
              aria-label={translate(locale, 'playbackSpeed')}
            >
              {PLAYBACK_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  aria-pressed={playbackRate === rate}
                  onClick={() => setPlaybackRate(rate)}
                >
                  {rate}×
                </button>
              ))}
            </div>
          </div>
        </>
      ) : (
        <p className="public-player__unavailable" role="status">
          {loadFailed
            ? translate(locale, 'thePublicListeningDerivativeCouldNot')
            : translate(locale, 'noPublicListeningDerivativeIsAvailable')}
        </p>
      )}
      {loadFailed && (
        <button
          className="button button--quiet"
          type="button"
          onClick={() => {
            setFailedUrl(undefined)
            setAttempt((value) => value + 1)
          }}
        >
          {translate(locale, 'retryAudio')}
        </button>
      )}
      <div aria-live="polite">
        {' '}
        <button className="text-button" type="button" onClick={() => void copyCitation()}>
          {copiedCitation ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copiedCitation ? translate(locale, 'citationCopied') : translate(locale, 'copyCitation')}
        </button>
        {credit === 'blocked' && (
          <label>
            {translate(locale, 'publicCreditFallback')}
            <textarea readOnly value={citation} onFocus={(e) => e.target.select()} />
          </label>
        )}
      </div>
      {item.tags.length > 0 && (
        <div className="public-player__tags">
          {item.tags.map((tag) => (
            <span key={tag} className="public-player__tag">
              #{tag}
            </span>
          ))}
        </div>
      )}
      {item.listeningRecords.length > 0 && (
        <div className="public-player__listenings">
          <h3>
            {translate(locale, 'listeningNotes')} ({item.listeningRecords.length})
          </h3>
          {!allNotes && item.listeningRecords.length > 2 && (
            <button type="button" className="text-button" onClick={() => showAllNotes(true)}>
              {translate(locale, 'publicAllNotes')}
            </button>
          )}
          {item.listeningRecords.slice(0, allNotes ? undefined : 2).map((record) => (
            <blockquote key={record.id}>
              {record.title && <strong>{record.title}: </strong>}
              {record.body}
            </blockquote>
          ))}
        </div>
      )}
      <footer>
        {location && (
          <span>
            <MapPin aria-hidden="true" /> {publicPlaceLabel(location, locale)}
          </span>
        )}
        <span>
          {(item.rights.license && licenseLabel(item.rights.license, locale)) ||
            translate(locale, 'rightsStatementNotSupplied')}
        </span>
      </footer>
    </article>
  )
}
