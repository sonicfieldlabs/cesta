import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { IngestRequest, LocalLibraryController } from '@cesta/client'
import { type Activity, type ConsentStatus, updateItem } from '@cesta/domain'
import { deserializeItemSidecar, serializeItemSidecar } from '@cesta/export'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { DraftContext, type DraftGuard } from '../src/components/draftGuard.js'
import { ImportAudioDrawer } from '../src/features/import/ImportAudioDrawer.js'
import { audioImportRequest, needsImportRightsReview } from '../src/features/import/importRights.js'

afterEach(() => {
  vi.restoreAllMocks()
})

const owner = seedUsers[0]!
const activity = seedActivities[0]!
const request = {
  workspaceId: seedWorkspace.id,
  projectId: activity.projectId,
  activityId: activity.id,
  ownerUserId: owner.id,
  createdByUserId: owner.id,
  recordistActorId: owner.actorId,
  language: 'en' as const,
  title: 'Synthetic',
  sourcePath: '/demo/mock.wav',
  visibility: 'private' as const,
}

it('retains restrictions and rejects every combination of inherited grants through sidecar round trip', async () => {
  const statuses: ConsentStatus[] = [
    'pending',
    'unknown',
    'withdrawn',
    'restricted',
    'granted',
    'not_required',
  ]
  for (const consentStatus of statuses) {
    for (const publicationAllowed of [true, false]) {
      for (const machineProcessingAllowed of [true, false]) {
        const selected: Activity = {
          ...activity,
          defaultRights: {
            consentStatus,
            publicationAllowed,
            machineProcessingAllowed,
            downloadPolicy: 'public_original',
            sensitivity: 'confidential',
            publicLocationPolicy: 'exact',
          },
        }
        const importRequest = audioImportRequest(request, owner.displayName, 'hidden', selected)
        expect(importRequest.rights).toMatchObject({
          consentStatus: ['granted', 'not_required'].includes(consentStatus)
            ? 'pending'
            : consentStatus,
          publicationAllowed: false,
          machineProcessingAllowed: false,
          downloadPolicy: 'none',
          sensitivity: 'confidential',
          publicLocationPolicy: 'hidden',
        })
        const item = { ...cloneSeedItems()[0]!, rights: importRequest.rights }
        const exported = await deserializeItemSidecar(serializeItemSidecar(item))
        expect(exported.rights).toEqual(importRequest.rights)
      }
    }
  }
  expect(audioImportRequest(request, owner.displayName, 'hidden').rights.consentStatus).toBe(
    'pending',
  )
})

it('flags historical grants without changing existing rights or flagging approved edits', () => {
  const item = cloneSeedItems()[0]!
  item.customFields['cesta:derivatives'] = {}
  const rights = { ...item.rights, publicationAllowed: true, consentStatus: 'granted' as const }
  const legacy = { ...item, rights }
  const original = structuredClone(legacy)
  expect(needsImportRightsReview(legacy)).toBe(true)
  expect(legacy).toEqual(original)
  const approved = updateItem(item, { rights }, item.revision, new Date(), owner.actorId)
  expect(needsImportRightsReview(approved)).toBe(false)
})

it.each([1, 2])(
  'protects prepared imports and uses restrictive rights for %i files and retries',
  async (count) => {
    const candidates = Array.from({ length: count }, (_, i) => ({
      path: '/demo/' + i + '.wav',
      name: i + '.wav',
      sizeBytes: 12,
    }))
    const imported = vi.fn(async (attempt: IngestRequest) => {
      throw new Error('synthetic failure ' + attempt.title)
    })
    const controller = {
      mode: 'native',
      getStatus: async () => ({ path: '/demo' }),
      chooseAudioFile: async () => candidates[0],
      chooseAudioFolder: async () => candidates,
      importAudio: imported,
    } as unknown as LocalLibraryController
    const close = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const guards = new Set<DraftGuard>()
    render(
      <DraftContext.Provider value={guards}>
        <ImportAudioDrawer
          controller={controller}
          workspace={seedWorkspace}
          projects={seedProjects}
          activities={[
            {
              ...activity,
              defaultRights: {
                publicationAllowed: true,
                machineProcessingAllowed: true,
                consentStatus: 'granted',
              },
            },
          ]}
          currentUser={owner}
          locale="en"
          onClose={close}
          onImported={vi.fn()}
          onLibraryChanged={vi.fn()}
          onOpenItem={vi.fn()}
          onReviewInbox={vi.fn()}
        />
      </DraftContext.Provider>,
    )
    expect([...guards][0]?.dirty).toBe(false)
    fireEvent.click(
      screen.getByRole('button', { name: count === 1 ? /Choose WAV/ : /Choose recorder folder/ }),
    )
    const title = await screen.findByLabelText('Title for 0.wav')
    fireEvent.change(title, { target: { value: 'Título original' } })
    fireEvent.change(screen.getByLabelText('Activity / walk'), { target: { value: activity.id } })
    expect([...guards][0]?.dirty).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    expect(title).toHaveValue('Título original')
    fireEvent.click(screen.getByRole('button', { name: /Preserve and import/ }))
    expect([...guards][0]?.blocked).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry failed' }))
    await waitFor(() => expect(imported).toHaveBeenCalledTimes(2 * count))
    expect(imported.mock.calls[0]?.[0].title).toBe('Título original')
    for (const [attempt] of imported.mock.calls) {
      expect(attempt.activityId).toBe(activity.id)
      expect(attempt.rights).toMatchObject({
        publicationAllowed: false,
        machineProcessingAllowed: false,
        consentStatus: 'pending',
      })
    }
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close import' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledTimes(2)
  },
)
