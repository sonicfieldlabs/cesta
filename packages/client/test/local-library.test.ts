import { describe, expect, it } from 'vitest'
import type { StableId } from '@cesta/domain'
import {
  importAudioBatch,
  type ImportCandidate,
  type IngestRequest,
  type LocalLibraryController,
} from '../src/local-library.js'

const id = (suffix: string) =>
  `urn:uuid:019e0000-0000-7000-8000-${suffix.padStart(12, '0')}` as StableId

function request(candidate: ImportCandidate): IngestRequest {
  return {
    sourcePath: candidate.path,
    workspaceId: id('1'),
    projectId: id('2'),
    activityId: id('3'),
    ownerUserId: id('4'),
    createdByUserId: id('4'),
    recordistActorId: id('5'),
    title: candidate.name,
    language: 'en',
    visibility: 'project',
    rights: {
      license: 'all-rights-reserved',
      consentStatus: 'unknown',
      sensitivity: 'normal',
      publicationAllowed: false,
      machineProcessingAllowed: false,
      publicLocationPolicy: 'blurred',
    },
  }
}

describe('recorder-folder batch ingestion', () => {
  it('retains one file failure and continues the remaining ordered imports', async () => {
    const candidates: ImportCandidate[] = ['001.wav', '002.wav', '003.wav'].map((name) => ({
      path: `/recorder/${name}`,
      name,
      sizeBytes: 42,
    }))
    const calls: string[] = []
    const overallProgress: number[] = []
    const controller: Pick<LocalLibraryController, 'importAudio'> = {
      async importAudio(input, onProgress) {
        calls.push(input.sourcePath)
        if (input.sourcePath.endsWith('002.wav')) throw new Error('Controlled extractor failure.')
        onProgress({
          jobId: id(String(calls.length)),
          stage: 'ready',
          completedSteps: 8,
          totalSteps: 8,
          percent: 100,
          message: 'Ready.',
          warnings: [],
        })
        return {
          itemId: id(String(100 + calls.length)),
          assetId: id(String(200 + calls.length)),
          itemSidecar: {},
          sidecarPath: `/library/${calls.length}.json`,
          originalPath: `/library/${calls.length}.wav`,
          originalSha256: 'a'.repeat(64),
          artifacts: [],
          job: {
            id: id(String(calls.length)),
            state: 'succeeded',
            stage: 'ready',
            progressPercent: 100,
          },
          warnings: [],
        }
      },
    }

    const result = await importAudioBatch(
      controller,
      candidates.map((candidate) => ({ candidate, request: request(candidate) })),
      (progress) => overallProgress.push(progress.overallPercent),
    )

    expect(calls).toEqual(candidates.map((candidate) => candidate.path))
    expect(result.imported).toHaveLength(2)
    expect(result.failures).toEqual([
      { candidate: candidates[1], message: 'Controlled extractor failure.' },
    ])
    expect(overallProgress.at(-1)).toBe(100)
  })
})
