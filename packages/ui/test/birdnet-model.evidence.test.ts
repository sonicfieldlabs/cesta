// @vitest-environment node
/**
 * Runs the real BirdNET 2.4 model on a real recording, on the TensorFlow.js CPU backend.
 * Needs files that are not in the repository, so it runs only when pointed at them:
 *
 *   CESTA_BIRDNET_MODEL_DIR  a directory holding the pinned model files (see birdnetManifest.ts)
 *   CESTA_BIRDNET_PCM_F32    a recording as 48 kHz mono float32 little-endian samples
 *   CESTA_BIRDNET_EXPECT     the scientific name the recording is known to contain
 *
 * Example: ffmpeg -i take.wav -ac 1 -ar 48000 -f f32le take.f32
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as tf from '@tensorflow/tfjs'
import { describe, expect, it } from 'vitest'
import { parseLabels } from '../src/features/bioacoustics/birdnetLogic.js'
import { BIRDNET_MANIFEST } from '../src/features/bioacoustics/birdnetManifest.js'
import {
  analyzePcmWithBirdnet,
  birdnetAreaScores,
  birdnetPredictor,
} from '../src/features/bioacoustics/birdnetRunner.js'
import { sha256Hex } from '../src/features/bioacoustics/birdnetStorage.js'
import { birdnetModelHandler, registerBirdnetOps } from '../src/features/bioacoustics/birdnetTf.js'

const modelDir = process.env.CESTA_BIRDNET_MODEL_DIR
const pcmPath = process.env.CESTA_BIRDNET_PCM_F32
const expected = process.env.CESTA_BIRDNET_EXPECT

describe('BirdNET 2.4 on a real recording', () => {
  it.skipIf(!modelDir || !pcmPath || !expected)(
    'finds the expected species with the pinned model',
    async () => {
      const verified = BIRDNET_MANIFEST.files
      const read = async (path: string) => {
        const bytes = await readFile(join(modelDir!, path))
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        // The same check the app makes when it installs the model.
        expect(await sha256Hex(buffer as ArrayBuffer)).toBe(verified[path]?.sha256)
        return buffer as ArrayBuffer
      }

      await tf.setBackend('cpu')
      registerBirdnetOps(tf)
      const model = await tf.loadLayersModel(birdnetModelHandler(read))
      const labelsText = new TextDecoder()
      const labelsEn = parseLabels(labelsText.decode(await read('labels/en_us.txt')))
      const labelsEs = parseLabels(labelsText.decode(await read('labels/es.txt')))
      // The area model: a place and week where the species is expected (Amsterdam, late May).
      const area = await tf.loadGraphModel(birdnetModelHandler(read, 'area-model/'))
      const geoscores = await birdnetAreaScores(tf, area, { lat: 52.37, lng: 4.9 }, 21)
      area.dispose()
      expect(geoscores.length).toBe(labelsEn.length)
      const expectedIndex = labelsEn.findIndex((label) => label.scientific === expected)
      console.info(`area score for ${expected}: ${geoscores[expectedIndex]?.toFixed(3)}`)

      const raw = await readFile(pcmPath!)
      const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)

      const started = Date.now()
      const result = await analyzePcmWithBirdnet({
        request: {
          pcmSamples: pcm,
          sampleRate: 48_000,
          channels: 1,
          minConfidence: 0.25,
          locale: 'en',
        },
        predict: birdnetPredictor(tf, model),
        labelsEn,
        labelsEs,
        geoscores: null,
        week: 20,
        runtime: 'tfjs-cpu',
      })
      model.dispose()

      console.info(
        JSON.stringify(
          {
            seconds: pcm.length / 48_000,
            elapsedMs: Date.now() - started,
            species: result.species.map((entry) => ({
              scientific: entry.scientific,
              common: entry.common,
              maxConfidence: entry.maxConfidence,
              detections: entry.detections.length,
            })),
          },
          null,
          2,
        ),
      )
      expect(result.species.map((entry) => entry.scientific)).toContain(expected)
    },
    600_000,
  )
})
