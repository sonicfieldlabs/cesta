import { FileAudio, Trash2, Upload } from 'lucide-react'
import type { RefObject } from 'react'
import type { Item, Locale, MediaAttachment, StableId, UserProfile } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { formatBytes, formatDate, userName } from '../../utils.js'
import { AttachmentsPanel } from './AttachmentsPanel.js'
import { assetRoleText } from './itemEditorLabels.js'

export interface ItemFilesTabProps {
  item: Item
  locale: Locale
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
  referencedAssets,
  resolveAttachmentUrl,
  onAttachAudio,
  onRemoveAsset,
  onAddAttachmentFiles,
  onUpdateAttachment,
  onRemoveAttachment,
  onReorderAttachments,
}: ItemFilesTabProps) {
  return (
    <section className="editor-section">
      <div className="section-heading">
        <h2>{translate(locale, 'files')}</h2>
        <input
          ref={audioInputRef}
          className="sr-only"
          type="file"
          accept="audio/*"
          onChange={async (event) => {
            const file = event.target.files?.[0]
            if (file) await onAttachAudio(file)
            event.target.value = ''
          }}
        />
        <button
          className="button button--quiet"
          type="button"
          onClick={() => audioInputRef.current?.click()}
        >
          <Upload aria-hidden="true" /> {translate(locale, 'addAudioReference')}
        </button>
      </div>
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
