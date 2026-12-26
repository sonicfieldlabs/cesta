import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Maximize2,
  Paperclip,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { resolveBrowserAttachmentUrl } from '@cesta/client'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'
import { claimAudioFocus, type AudioFocusClaim } from '../../playback/audioFocus.js'
import type {
  Locale,
  MediaAttachment,
  MediaAttachmentKind,
  StableId,
  Visibility,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { formatBytes } from '../../utils.js'

export interface AttachmentsPanelProps {
  attachments: MediaAttachment[]
  locale: Locale
  resolveUrl?: (attachment: MediaAttachment) => string | undefined
  onAddFiles: (files: File[]) => Promise<void>
  onUpdate: (
    attachmentId: StableId,
    changes: Partial<
      Pick<MediaAttachment, 'kind' | 'caption' | 'altText' | 'isCover' | 'visibility'>
    >,
  ) => Promise<void>
  onRemove: (attachmentId: StableId) => Promise<void>
  onReorder: (orderedIds: StableId[]) => Promise<void>
  compact?: boolean
  onTextDraft?: (id: StableId, field: 'caption' | 'altText', value: string) => void
}

export function AttachmentsPanel({
  attachments,
  locale,
  resolveUrl,
  onAddFiles,
  onUpdate,
  onRemove,
  onReorder,
  compact = false,
  onTextDraft,
}: AttachmentsPanelProps) {
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)

  const sorted = useMemo(
    () => [...attachments].sort((left, right) => left.order - right.order),
    [attachments],
  )
  const imageItems = useMemo(
    () =>
      sorted.filter(
        (entry) =>
          entry.kind === 'image' || entry.kind === 'sketch' || entry.mimeType.startsWith('image/'),
      ),
    [sorted],
  )

  const activeLightboxItem =
    lightboxIndex !== null && lightboxIndex >= 0 && lightboxIndex < imageItems.length
      ? imageItems[lightboxIndex]
      : undefined

  const lightboxRef = useModalFocusTrap<HTMLDivElement>(activeLightboxItem !== undefined, () =>
    setLightboxIndex(null),
  )

  useEffect(() => {
    if (lightboxIndex === null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' && imageItems.length > 1) {
        setLightboxIndex((current) => (current === null ? null : (current + 1) % imageItems.length))
      } else if (event.key === 'ArrowLeft' && imageItems.length > 1) {
        setLightboxIndex((current) =>
          current === null ? null : (current - 1 + imageItems.length) % imageItems.length,
        )
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxIndex, imageItems.length])

  function urlFor(attachment: MediaAttachment): string | undefined {
    return resolveUrl?.(attachment) ?? resolveBrowserAttachmentUrl(attachment)
  }

  async function handleFiles(fileList: FileList | File[] | null) {
    if (!fileList) return
    const files = Array.from(fileList).filter((file) => file.size > 0)
    if (files.length === 0) return
    setUploading(true)
    setError('')
    try {
      await onAddFiles(files)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unexpectedError'))
    } finally {
      setUploading(false)
    }
  }

  async function moveAttachment(index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= sorted.length) return
    const nextOrder = sorted.map((entry) => entry.id)
    const [moved] = nextOrder.splice(index, 1)
    if (!moved) return
    nextOrder.splice(target, 0, moved)
    setError('')
    try {
      await onReorder(nextOrder)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unexpectedError'))
    }
  }

  async function safeUpdate(
    attachmentId: StableId,
    changes: Partial<
      Pick<MediaAttachment, 'kind' | 'caption' | 'altText' | 'isCover' | 'visibility'>
    >,
  ) {
    setError('')
    try {
      await onUpdate(attachmentId, changes)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unexpectedError'))
    }
  }

  async function safeRemove(attachmentId: StableId) {
    setError('')
    try {
      await onRemove(attachmentId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : translate(locale, 'unexpectedError'))
    }
  }

  return (
    <section className={`attachments-panel ${compact ? 'attachments-panel--compact' : ''}`}>
      <div className="section-heading">
        <h3>
          {translate(locale, 'attachments')}
          {sorted.length > 0 && <span className="attachments-count"> ({sorted.length})</span>}
        </h3>
        <div className="attachments-actions">
          <input
            ref={fileInputRef}
            tabIndex={-1}
            aria-label={translate(locale, 'addAttachments')}
            className="sr-only"
            type="file"
            multiple
            accept="image/*,application/pdf,text/plain,text/markdown,video/*"
            onChange={(event) => {
              void handleFiles(event.target.files)
              event.target.value = ''
            }}
          />
          <input
            ref={cameraInputRef}
            tabIndex={-1}
            aria-label={translate(locale, 'capturePhoto')}
            className="sr-only"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(event) => {
              void handleFiles(event.target.files)
              event.target.value = ''
            }}
          />
          <button
            className="button button--quiet"
            type="button"
            disabled={uploading}
            onClick={() => cameraInputRef.current?.click()}
          >
            <Camera aria-hidden="true" /> {translate(locale, 'capturePhoto')}
          </button>
          <button
            className="button button--quiet"
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload aria-hidden="true" /> {translate(locale, 'addAttachments')}
          </button>
        </div>
      </div>

      <div
        className="attachments-dropzone"
        data-dragging={dragging}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          void handleFiles(event.dataTransfer.files)
        }}
      >
        <span>{translate(locale, 'dropAttachmentsHint')}</span>
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {sorted.length === 0 ? (
        <p className="attachments-empty">{translate(locale, 'noAttachmentsYet')}</p>
      ) : (
        <div className="attachments-grid">
          {sorted.map((attachment, index) => {
            const url = urlFor(attachment)
            const isVisual =
              attachment.kind === 'image' ||
              attachment.kind === 'sketch' ||
              attachment.mimeType.startsWith('image/')
            const imageIndex = imageItems.findIndex((entry) => entry.id === attachment.id)
            return (
              <AttachmentCard
                key={attachment.id}
                attachment={attachment}
                index={index}
                total={sorted.length}
                url={url}
                isVisual={isVisual}
                locale={locale}
                compact={compact}
                onTextDraft={onTextDraft}
                onOpenLightbox={
                  isVisual && url && imageIndex >= 0
                    ? () => setLightboxIndex(imageIndex)
                    : undefined
                }
                onMoveLeft={() => void moveAttachment(index, -1)}
                onMoveRight={() => void moveAttachment(index, 1)}
                onUpdate={(changes) => safeUpdate(attachment.id, changes)}
                onRemove={() => safeRemove(attachment.id)}
              />
            )
          })}
        </div>
      )}

      {activeLightboxItem && (
        <div
          ref={lightboxRef}
          className="attachment-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={activeLightboxItem.caption || activeLightboxItem.originalFilename}
          onClick={() => setLightboxIndex(null)}
        >
          <div
            className="attachment-lightbox__content"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="attachment-lightbox__header">
              <div>
                <strong>{activeLightboxItem.caption || activeLightboxItem.originalFilename}</strong>
                <small>
                  {activeLightboxItem.originalFilename}
                  {activeLightboxItem.width && activeLightboxItem.height
                    ? ` · ${activeLightboxItem.width}×${activeLightboxItem.height}`
                    : ''}
                  {' · '}
                  {formatBytes(activeLightboxItem.fileSizeBytes, locale)}
                </small>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={translate(locale, 'close')}
                onClick={() => setLightboxIndex(null)}
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <div className="attachment-lightbox__stage">
              {imageItems.length > 1 && (
                <button
                  type="button"
                  className="icon-button attachment-lightbox__nav"
                  aria-label={translate(locale, 'previous')}
                  onClick={() =>
                    setLightboxIndex((current) =>
                      current === null
                        ? null
                        : (current - 1 + imageItems.length) % imageItems.length,
                    )
                  }
                >
                  <ChevronLeft aria-hidden="true" />
                </button>
              )}
              <img
                src={urlFor(activeLightboxItem)}
                alt={
                  activeLightboxItem.altText ||
                  activeLightboxItem.caption ||
                  activeLightboxItem.originalFilename
                }
              />
              {imageItems.length > 1 && (
                <button
                  type="button"
                  className="icon-button attachment-lightbox__nav"
                  aria-label={translate(locale, 'next')}
                  onClick={() =>
                    setLightboxIndex((current) =>
                      current === null ? null : (current + 1) % imageItems.length,
                    )
                  }
                >
                  <ChevronRight aria-hidden="true" />
                </button>
              )}
            </div>
            {activeLightboxItem.altText && (
              <p className="attachment-lightbox__alt">{activeLightboxItem.altText}</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function AttachmentCard({
  attachment,
  index,
  total,
  url,
  isVisual,
  locale,
  compact,
  onTextDraft,
  onOpenLightbox,
  onMoveLeft,
  onMoveRight,
  onUpdate,
  onRemove,
}: {
  attachment: MediaAttachment
  index: number
  total: number
  url?: string
  isVisual: boolean
  locale: Locale
  compact: boolean
  onTextDraft?: AttachmentsPanelProps['onTextDraft']
  onOpenLightbox?: () => void
  onMoveLeft: () => void
  onMoveRight: () => void
  onUpdate: (
    changes: Partial<
      Pick<MediaAttachment, 'kind' | 'caption' | 'altText' | 'isCover' | 'visibility'>
    >,
  ) => Promise<void>
  onRemove: () => Promise<void>
}) {
  const [captionDraft, setCaptionDraft] = useState<{ base: string; value: string }>({
    base: attachment.caption ?? '',
    value: attachment.caption ?? '',
  })
  const [confirmingPublic, setConfirmingPublic] = useState(false)
  const [altDraft, setAltDraft] = useState<{ base: string; value: string }>({
    base: attachment.altText ?? '',
    value: attachment.altText ?? '',
  })

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const videoFocusClaimRef = useRef<AudioFocusClaim | null>(null)

  useEffect(
    () => () => {
      videoFocusClaimRef.current?.release()
      videoFocusClaimRef.current = null
    },
    [],
  )

  const captionValue =
    captionDraft.base === (attachment.caption ?? '')
      ? captionDraft.value
      : (attachment.caption ?? '')
  const altValue =
    altDraft.base === (attachment.altText ?? '') ? altDraft.value : (attachment.altText ?? '')

  return (
    <article className="attachment-card" data-cover={Boolean(attachment.isCover)}>
      <div className="attachment-card__preview">
        {isVisual && url ? (
          <button
            type="button"
            className="attachment-card__thumb-button"
            aria-label={`${translate(locale, 'openLightbox')}: ${attachment.originalFilename}`}
            onClick={onOpenLightbox}
          >
            <img
              src={url}
              alt={attachment.altText || attachment.caption || attachment.originalFilename}
            />
            <span className="attachment-card__zoom">
              <Maximize2 aria-hidden="true" />
            </span>
          </button>
        ) : attachment.kind === 'video' && url ? (
          <video
            ref={videoRef}
            src={url}
            controls
            preload="metadata"
            className="attachment-card__video"
            onPlay={() => {
              videoFocusClaimRef.current?.release()
              videoFocusClaimRef.current = claimAudioFocus('media', () => {
                videoRef.current?.pause()
              })
            }}
            onPause={() => {
              videoFocusClaimRef.current?.release()
              videoFocusClaimRef.current = null
            }}
            onEnded={() => {
              videoFocusClaimRef.current?.release()
              videoFocusClaimRef.current = null
            }}
          />
        ) : (
          <div className="attachment-card__placeholder">
            {attachment.kind === 'document' ? (
              <FileText aria-hidden="true" />
            ) : attachment.kind === 'video' ? (
              <Film aria-hidden="true" />
            ) : isVisual ? (
              <ImageIcon aria-hidden="true" />
            ) : (
              <Paperclip aria-hidden="true" />
            )}
            <span>{attachment.originalFilename}</span>
            {url && (
              <span className="attachment-card__file-actions">
                <a href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink aria-hidden="true" />
                  {translate(locale, 'attachmentOpen')}
                </a>
                <a href={url} download={attachment.originalFilename}>
                  <Download aria-hidden="true" />
                  {translate(locale, 'attachmentDownload')}
                </a>
              </span>
            )}
          </div>
        )}
        {attachment.isCover && (
          <span className="attachment-card__cover-badge">
            <Star aria-hidden="true" /> {translate(locale, 'coverImage')}
          </span>
        )}
      </div>

      <div className="attachment-card__body">
        <div className="attachment-card__meta">
          <strong title={attachment.originalFilename}>{attachment.originalFilename}</strong>
          <small>
            {formatBytes(attachment.fileSizeBytes, locale)}
            {attachment.width && attachment.height
              ? ` · ${attachment.width}×${attachment.height}`
              : ''}
          </small>
        </div>

        <label className="attachment-field">
          <span>{translate(locale, 'caption')}</span>
          <input
            value={captionValue}
            placeholder={translate(locale, 'caption')}
            onChange={(event) => {
              setCaptionDraft({ base: attachment.caption ?? '', value: event.target.value })
              onTextDraft?.(attachment.id, 'caption', event.target.value)
            }}
            onBlur={() => {
              const trimmed = captionValue.trim()
              if (trimmed !== (attachment.caption ?? '')) {
                void onUpdate({ caption: trimmed || undefined })
              }
            }}
          />
        </label>

        {!compact && (
          <>
            {isVisual && (
              <label className="attachment-field">
                <span>{translate(locale, 'altText')}</span>
                <input
                  value={altValue}
                  placeholder={translate(locale, 'altText')}
                  onChange={(event) => {
                    setAltDraft({ base: attachment.altText ?? '', value: event.target.value })
                    onTextDraft?.(attachment.id, 'altText', event.target.value)
                  }}
                  onBlur={() => {
                    const trimmed = altValue.trim()
                    if (trimmed !== (attachment.altText ?? '')) {
                      void onUpdate({ altText: trimmed || undefined })
                    }
                  }}
                />
              </label>
            )}
            <div className="attachment-card__selects">
              <select
                aria-label={translate(locale, 'attachmentKind')}
                value={attachment.kind}
                onChange={(event) =>
                  void onUpdate({ kind: event.target.value as MediaAttachmentKind })
                }
              >
                <option value="image">{translate(locale, 'attachmentImage')}</option>
                <option value="sketch">{translate(locale, 'attachmentSketch')}</option>
                <option value="document">{translate(locale, 'attachmentDocument')}</option>
                <option value="video">{translate(locale, 'attachmentVideo')}</option>
                <option value="other">{translate(locale, 'attachmentOther')}</option>
              </select>
              <select
                aria-label={translate(locale, 'visibility')}
                value={attachment.visibility}
                onChange={(event) => {
                  const visibility = event.target.value as Visibility
                  // Making a file public is asked for; every other change applies at once.
                  if (visibility === 'public') setConfirmingPublic(true)
                  else void onUpdate({ visibility })
                }}
              >
                <option value="private">{translate(locale, 'private')}</option>
                <option value="project">{translate(locale, 'project')}</option>
                <option value="restricted">{translate(locale, 'restricted')}</option>
                <option value="link">{translate(locale, 'link')}</option>
                <option value="public">{translate(locale, 'public')}</option>
              </select>
            </div>
            {confirmingPublic && (
              <div className="attachment-card__confirm" role="alertdialog">
                <p>{translate(locale, 'attachmentPublicConfirm')}</p>
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => {
                    setConfirmingPublic(false)
                    void onUpdate({ visibility: 'public' })
                  }}
                >
                  {translate(locale, 'attachmentMakePublic')}
                </button>
                <button
                  className="button button--primary"
                  type="button"
                  onClick={() => setConfirmingPublic(false)}
                >
                  {translate(locale, 'cancel')}
                </button>
              </div>
            )}
          </>
        )}

        <div className="attachment-card__footer">
          {isVisual && !attachment.isCover && (
            <button
              type="button"
              className="text-button"
              onClick={() => void onUpdate({ isCover: true })}
            >
              <Star aria-hidden="true" /> {translate(locale, 'setAsCover')}
            </button>
          )}
          <div className="attachment-card__order">
            <button
              type="button"
              className="icon-button"
              aria-label={translate(locale, 'moveLeft')}
              disabled={index === 0}
              onClick={onMoveLeft}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={translate(locale, 'moveRight')}
              disabled={index === total - 1}
              onClick={onMoveRight}
            >
              <ChevronRight aria-hidden="true" />
            </button>
            <ConfirmDeleteButton
              className="icon-button danger-button"
              locale={locale}
              label={`${translate(locale, 'remove')} ${attachment.originalFilename}`}
              onConfirm={() => void onRemove()}
            >
              <Trash2 aria-hidden="true" />
            </ConfirmDeleteButton>
          </div>
        </div>
      </div>
    </article>
  )
}
