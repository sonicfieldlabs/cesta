// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearPersistedBrowserAudio, IndexedDbItemRepository, poolPayloadFor } from '@cesta/client'
import { createStableId, type Item } from '@cesta/domain'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedUsers,
  seedWorkspace,
} from '@cesta/testing'
import { useCaptureActions as makeCaptureActions } from '../src/app/useCaptureActions.js'
import { pcmChunksToWavFile } from '../src/features/recorder/recorderEngine.js'
import { CANONICAL_EXERCISES } from '../src/features/study/canonicalExercises.js'

const repositories: IndexedDbItemRepository[] = []
afterEach(async () => {
  for (const repository of repositories.splice(0)) repository.dispose()
  await clearPersistedBrowserAudio()
})

function profile(items: Item[] = []) {
  const name = createStableId()
  function open() {
    const repository = new IndexedDbItemRepository(name, 'legacy-' + name, items)
    repositories.push(repository)
    return repository
  }
  const repository = open()
  const context = {
    repository,
    workspace: seedWorkspace,
    localContributor: seedUsers[0],
    items,
    setItems: vi.fn(),
    projects: seedProjects,
    activities: seedActivities,
    projectTemplates: [],
    locale: 'en',
    setSelectedId: vi.fn(),
    setOpenItemId: vi.fn(),
    notify: vi.fn(),
  } as unknown as Parameters<typeof makeCaptureActions>[0]
  return {
    ...makeCaptureActions(context),
    async reopen() {
      repository.dispose()
      const saved = await open().list()
      expect(saved).toHaveLength(1)
      return saved[0]!
    },
  }
}

const exercise = {
  exercise: CANONICAL_EXERCISES[0]!,
  projectId: seedProjects[0]!.id,
  title: 'Synthetic exercise',
  responseBody: 'Synthetic private response',
  conditions: 'Synthetic conditions',
  method: 'headphones',
  durationSec: 20,
}
const startedAt = new Date('2026-01-01T00:00:00Z')
function take() {
  return {
    startedAt,
    durationMs: 1000,
    sampleRate: 8000,
    channels: 1,
    mimeType: 'audio/wav',
    micLabel: 'Synthetic',
    levelStats: null,
    splOffsetDb: null,
    markers: [{ id: 'mark-1', offsetMs: 100, label: 'Synthetic marker' }],
    file: pcmChunksToWavFile([new Int16Array(8000).fill(300)], 8000, 1, startedAt),
  }
}

describe('offline capture audience after reopen', () => {
  it('keeps recorder notes private under a Project Activity and uses the reviewed fix time', async () => {
    const { saveFieldRecorderTake, reopen } = profile()
    const capturedAt = '2026-01-01T00:00:05.000Z'
    await saveFieldRecorderTake({
      take: take(),
      projectId: seedProjects[0]!.id,
      activityId: seedActivities[0]!.id,
      title: 'Synthetic recording',
      notes: 'Synthetic private notes',
      coordinates: { lat: 1, lng: -2, accuracyM: 3, capturedAt },
      visibility: 'private',
      recordVisibility: 'project',
    })
    const saved = await reopen()
    expect(saved.visibility).toBe('private')
    expect(saved.provenance['/visibility']).toMatchObject({ source: 'user', acceptedByUser: true })
    expect(saved.rights.publicLocationPolicy).toBe('hidden')
    expect(saved.locations[0]).toMatchObject({
      createdAt: capturedAt,
      accuracyM: 3,
      privacy: 'hidden',
    })
    expect(saved.locations[0]?.publicGeometry).toBeUndefined()
    expect(saved.listeningRecords[0]).toMatchObject({
      visibility: 'private',
      body: 'Synthetic private notes',
    })
    expect(saved.summary).toBe('')
  })

  it('keeps a private marker record off the Project metadata payload and saves no unselected fix', async () => {
    const { saveFieldRecorderTake, reopen } = profile()
    await saveFieldRecorderTake({
      take: take(),
      projectId: seedProjects[0]!.id,
      title: 'Synthetic recording',
      notes: '',
      visibility: 'project',
      recordVisibility: 'private',
    })
    const saved = await reopen()
    expect(saved.visibility).toBe('project')
    expect(saved.locations).toHaveLength(0)
    expect(saved.captureEvents[0]?.locationId).toBeUndefined()
    expect(saved.listeningRecords[0]?.visibility).toBe('private')
    const metadata = poolPayloadFor(saved, { shareExactLocations: false })
    expect(metadata).toMatchObject({ visibility: 'project', summary: '', locations: [] })
    expect(JSON.stringify(metadata)).not.toContain('Synthetic marker')
  })

  it.each([
    [0, undefined, undefined, 'private', 'private'],
    [0, 'project', 'private', 'project', 'private'],
    [0, 'project', 'project', 'project', 'project'],
    [1, 'project', 'project', 'private', 'private'],
  ] as const)(
    'checks the saved exercise against Project %i and choices %s / %s',
    async (index, visibility, recordVisibility, expectedItem, expectedRecord) => {
      const { saveExerciseResponse, reopen } = profile()
      await saveExerciseResponse({
        ...exercise,
        projectId: seedProjects[index]!.id,
        visibility,
        recordVisibility,
      })
      const saved = await reopen()
      expect(saved.visibility).toBe(expectedItem)
      expect(saved.listeningRecords[0]?.visibility).toBe(expectedRecord)
      expect(saved.summary).not.toContain(exercise.responseBody)
    },
  )

  it.each(['private', 'project', 'public', 'restricted', 'link'] as const)(
    'attaches a private exercise record without changing the %s Item',
    async (visibility) => {
      const target = { ...cloneSeedItems()[0]!, visibility }
      const { saveExerciseResponse, reopen } = profile([target])
      await saveExerciseResponse({
        ...exercise,
        projectId: target.projectId,
        targetItemId: target.id,
        recordVisibility: 'private',
      })
      const saved = await reopen()
      expect(saved.visibility).toBe(visibility)
      expect(saved.listeningRecords.at(-1)).toMatchObject({
        visibility: 'private',
        body: exercise.responseBody,
      })
      expect(saved.listeningRecords.slice(0, -1)).toEqual(target.listeningRecords)
      expect(JSON.stringify(poolPayloadFor(saved, { shareExactLocations: false }))).not.toContain(
        exercise.responseBody,
      )
    },
  )
})
