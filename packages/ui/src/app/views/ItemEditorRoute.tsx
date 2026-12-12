import { dependsOnItem } from '../../features/composer/scoreReferences.js'
import { type Item } from '@cesta/domain'
import { primaryAudioAsset } from '../../utils.js'
import { useArchive } from '../ArchiveContext.js'
import { ItemEditor } from '../lazyViews.js'

export function ItemEditorRoute({ openItem }: { openItem: Item }) {
  const {
    demoMediaBaseUrl,
    localLibrary,
    mediaResolver,
    attachmentResolver,
    localContributor,
    items,
    workstationState,
    projects,
    activities,
    projectTemplates,
    locale,
    effectiveUsers,
    setEditorDirty,
    setOpenItemId,
    saveItem,
    exportItem,
    submitItem,
    archiveItem,
    playItemInMiniPlayer,
    attachNativeAudioToItem,
    attachNativeFileToItem,
    renderEditRecipe,
  } = useArchive()
  return (
    <ItemEditor
      item={openItem}
      archiveItems={items}
      referencedAssets={
        new Set(
          workstationState.scores.flatMap((score) =>
            score.tracks.flatMap((track) =>
              track.kind === 'sound' ? track.cues.map((cue) => cue.audioAssetId) : [],
            ),
          ),
        )
      }
      projects={projects}
      activities={activities}
      users={effectiveUsers}
      currentUser={localContributor}
      template={projectTemplates.find((template) => template.projectId === openItem.projectId)}
      locale={locale}
      mediaBaseUrl={demoMediaBaseUrl}
      mediaSources={(() => {
        const primary = primaryAudioAsset(openItem)
        return primary ? mediaResolver?.(openItem, primary) : undefined
      })()}
      resolveMediaSources={mediaResolver}
      resolveAttachmentUrl={attachmentResolver}
      nativeStorage={localLibrary?.mode === 'native'}
      onBack={() => {
        setEditorDirty(false)
        setOpenItemId(undefined)
      }}
      onDirtyChange={setEditorDirty}
      onSave={saveItem}
      dependentScores={workstationState.scores
        .filter((score) => dependsOnItem(score, openItem))
        .map((score) => score.title)}
      onArchive={archiveItem}
      onAttachNativeAudio={
        localLibrary?.mode === 'native' && localLibrary.saveRecording
          ? attachNativeAudioToItem
          : undefined
      }
      onAttachNativeFile={
        localLibrary?.mode === 'native' && localLibrary.saveAttachment
          ? attachNativeFileToItem
          : undefined
      }
      onPlayInMiniPlayer={(target) => playItemInMiniPlayer(target, items)}
      onRenderEditRecipe={localLibrary ? renderEditRecipe : undefined}
      onSubmit={submitItem}
      onExport={exportItem}
    />
  )
}
