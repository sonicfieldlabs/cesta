import { FileAudio, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Item, Locale, MediaAttachment, StableId, UserProfile } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { formatBytes, formatDate, userName } from '../../utils.js'
import { AttachmentsPanel, type AttachmentsPanelProps } from './AttachmentsPanel.js'
import { assetRoleText } from './itemEditorLabels.js'

export interface ItemFilesTabProps {
  item: Item
  locale: Locale
  readOnly?: boolean
  onTextDraft?: AttachmentsPanelProps['onTextDraft']
  audioInputRef: RefObject<HTMLInputElement | null>
  referencedAssets?: Set<StableId>
  resolveAttachmentUrl?: (item: Item, attachment: MediaAttachment) => string | undefined
  onAttachAudio: (file: File) => Promise<void>
  onRemoveAsset: (assetId: StableId) => Promise<void>
  onAddAttachmentFiles: (files: File[]) => Promise<void>
  onUpdateAttachment: (id: StableId, patch: Partial<MediaAttachment>) => Promise<void>
  onRemoveAttachment: (id: StableId) => Promise<void>
  onReorderAttachments: (ids: StableId[]) => Promise<void>
}

export function ItemFilesTab({
  item,
  locale,
  audioInputRef,
  readOnly,
  onTextDraft,
  referencedAssets,
  resolveAttachmentUrl,
  onAttachAudio,
  onRemoveAsset,
  onAddAttachmentFiles,
  onUpdateAttachment,
  onRemoveAttachment,
  onReorderAttachments,
}: ItemFilesTabProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [attaching, setAttaching] = useState('')
  const [cancelled, setCancelled] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const input = audioInputRef.current
    function cancel() {
      setCancelled(true)
      trigger.current?.focus()
    }
    input?.addEventListener('cancel', cancel)
    return () => input?.removeEventListener('cancel', cancel)
  }, [audioInputRef])

  return (
    <section className="editor-section" inert={readOnly}>
      <div className="section-heading">
        <h2>{translate(locale, 'files')}</h2>
        <input
          ref={audioInputRef}
          hidden
          tabIndex={-1}
          aria-label={translate(locale, 'addAudioReference')}
          type="file"
          accept="audio/*"
          onChange={async (event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            trigger.current?.focus()
            if (!file) {
              setCancelled(true)
              return
            }
            setAttaching(file.name)
            try {
              await onAttachAudio(file)
            } catch {
              setFailed(true)
            } finally {
              setAttaching('')
            }
          }}
        />
        <button
          ref={trigger}
          className="button button--quiet"
          type="button"
          aria-disabled={Boolean(attaching)}
          onClick={() => {
            if (attaching) return
            setCancelled(false)
            setFailed(false)
            audioInputRef.current?.click()
          }}
        >
          <Upload aria-hidden="true" /> {translate(locale, 'addAudioReference')}
        </button>
      </div>
      <div role="status">
        {attaching && translate(locale, 'attachingAudio', { name: attaching })}
        {cancelled && translate(locale, 'audioSelectionCancelled')}
      </div>
      {failed && <p role="alert">{translate(locale, 'unableToAttachAudio')}</p>}
      <p className="boundary-note">{translate(locale, 'audioReferenceWarning')}</p>
      <div className="file-list">
        {item.audioAssets.map((asset) => (
          <article key={asset.id}>
            <FileAudio aria-hidden="true" />
            <div>
              <h3>{asset.originalFilename}</h3>
              <p>
                {assetRoleText(asset.role, locale)} · {asset.mimeType} ·{' '}
                {formatBytes(asset.fileSizeBytes, locale)}
              </p>
              <code>{asset.sha256}</code>
            </div>
            {asset.role === 'original' || asset.role === 'preservation_master' ? (
              <small>{translate(locale, 'preservedOriginal')}</small>
            ) : referencedAssets?.has(asset.id) ||
              item.listeningRecords.some(
                (r) =>
                  r.target.assetId === asset.id ||
                  r.annotations.some((a) => a.targetAssetId === asset.id),
              ) ||
              item.editRecipes?.some((recipe) => recipe.sourceAssetId === asset.id) ||
              item.audioAssets.some((a) => a.sourceAssetId === asset.id) ? (
              <small>{translate(locale, 'linkedAudio')}</small>
            ) : (
              <ConfirmDeleteButton
                className="icon-button danger-button"
                locale={locale}
                label={`${translate(locale, 'remove')} ${asset.originalFilename}`}
                onConfirm={() => void onRemoveAsset(asset.id)}
              >
                <Trash2 aria-hidden="true" />
              </ConfirmDeleteButton>
            )}
          </article>
        ))}
      </div>
      <AttachmentsPanel
        attachments={item.attachments ?? []}
        onTextDraft={onTextDraft}
        locale={locale}
        resolveUrl={
          resolveAttachmentUrl ? (attachment) => resolveAttachmentUrl(item, attachment) : undefined
        }
        onAddFiles={onAddAttachmentFiles}
        onUpdate={onUpdateAttachment}
        onRemove={onRemoveAttachment}
        onReorder={onReorderAttachments}
      />
    </section>
  )
}

export function ItemHistoryTab({
  item,
  users,
  locale,
}: {
  item: Item
  users: UserProfile[]
  locale: Locale
}) {
  return (
    <section className="editor-section">
      <h2>{translate(locale, 'history')}</h2>
      <div className="history-list">
        {Object.entries(item.provenance).map(([path, provenance]) => (
          <article key={path}>
            <span>{provenance.source}</span>
            <div>
              <strong>{path}</strong>
              <p>
                {formatDate(provenance.updatedAt, locale)} ·{' '}
                {provenance.extractor ??
                  userName(users, provenance.actorId ?? item.createdByUserId)}
              </p>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
