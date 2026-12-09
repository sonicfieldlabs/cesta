export interface BirdnetManifestFile {
  readonly size: number
  readonly sha256: string
}

export interface BirdnetManifest {
  readonly model: string
  readonly modelVersion: string
  readonly repository: string
  readonly commit: string
  readonly officialSource: string
  readonly license: string
  readonly files: Readonly<Record<string, BirdnetManifestFile>>
}

/**
 * The analysis runtime exists (`birdnetRunner.ts`, TensorFlow.js loaded on first use) and has run
 * the pinned model on real recordings under Node on the CPU backend. It has not yet run in a
 * browser or in the desktop webview, so the Analyze actions stay hidden and the feature is still
 * presented as a weights manager. Flip this once an analysis has run end-to-end in both.
 */
export const BIRDNET_ANALYSIS_AVAILABLE = false

/** Local-storage key that shows the Analyze actions on this device for a qualification run. */
export const BIRDNET_QUALIFICATION_KEY = 'cesta:birdnet-qualification'

/**
 * Whether the Analyze actions are shown: once the feature is qualified, or on a device where
 * `localStorage['cesta:birdnet-qualification']` is `'on'` (set by hand for a qualification run;
 * see docs/operations/birdnet-qualification.md).
 */
export function birdnetAnalysisAvailable(): boolean {
  if (BIRDNET_ANALYSIS_AVAILABLE) return true
  try {
    return globalThis.localStorage?.getItem(BIRDNET_QUALIFICATION_KEY) === 'on'
  } catch {
    return false
  }
}

/**
 * Pinned BirdNET GLOBAL 6K V2.4 (TensorFlow.js) manifest.
 * Model weights are NEVER vendored into Cesta's repository or binaries
 * (BirdNET weights are CC BY-NC-SA 4.0; Cesta is AGPL-3.0). They are fetched
 * on-demand by the user and verified file-by-file against these SHA-256 hashes.
 */
export const BIRDNET_MANIFEST: BirdnetManifest = {
  model: 'BirdNET GLOBAL 6K',
  modelVersion: '2.4',
  repository: 'birdnet-team/real-time-pwa',
  commit: '5801fb639e786b0ccfcc265d64ed0b003334701f',
  officialSource:
    'https://raw.githubusercontent.com/birdnet-team/real-time-pwa/5801fb639e786b0ccfcc265d64ed0b003334701f/public/models/birdnet',
  license: 'CC BY-NC-SA 4.0 (BirdNET-Analyzer models); MIT reference runtime',
  files: {
    'model.json': {
      size: 893_632,
      sha256: 'cbc10d46bb3c5cac268e55ec3e1314cf520dfc0b15b626025cee941876d5e67a',
    },
    'group1-shard1of13.bin': {
      size: 4_194_304,
      sha256: '62c6e6135f2925785b15c872715df29587471d0d91b8a75f2707754d2d41c41b',
    },
    'group1-shard2of13.bin': {
      size: 4_194_304,
      sha256: '2c7356997fb3c74954adde1648a1e650eefff0ee2f6dceeba0f388f5bfc3b99f',
    },
    'group1-shard3of13.bin': {
      size: 4_194_304,
      sha256: '9405b2e71b22f68536a5e3b04bc593790e4f959e3a88bb815c680f26360beb55',
    },
    'group1-shard4of13.bin': {
      size: 4_194_304,
      sha256: '0c0f88923dac0712e5d0bfee9f50474a344ca6b08e3dfd7ff27e3ef6716d1693',
    },
    'group1-shard5of13.bin': {
      size: 4_194_304,
      sha256: 'f2f7acbf5cb470b9eb00d3de3f871143ac50f6aa3506a7e956bc91b7d91e48a9',
    },
    'group1-shard6of13.bin': {
      size: 4_194_304,
      sha256: '75782b73672c34a31cd111ce6816cab1ab6264e816c4baa15e811bce07bd7fe0',
    },
    'group1-shard7of13.bin': {
      size: 4_194_304,
      sha256: '0539c23ee436acbce0086e2fd40ed74f4f2f4fbdc262da5186e249f8e8b41afe',
    },
    'group1-shard8of13.bin': {
      size: 4_194_304,
      sha256: '7b4d62a8ba75ffa6c4327c8f9a9d06840f71e9bc52817cafe10ecbd57451cd02',
    },
    'group1-shard9of13.bin': {
      size: 4_194_304,
      sha256: '7e4720b896431303e5c6aa53744397a3c8ac3097c34a15d90ebe022d9e607a28',
    },
    'group1-shard10of13.bin': {
      size: 4_194_304,
      sha256: 'cf1dce3898e96c422596d2e0f64490263bc8d6bcb6e14bfb63467200938f195f',
    },
    'group1-shard11of13.bin': {
      size: 4_194_304,
      sha256: '6601c211eb0de4b13773065759867c9e0948b87bdd2652fbff1d32ec8f3d30c5',
    },
    'group1-shard12of13.bin': {
      size: 4_194_304,
      sha256: '539c5bf4e5cad4e050ce06cc0b34f4f43d8f6729797823fe9dc7a8c6e2665511',
    },
    'group1-shard13of13.bin': {
      size: 990_032,
      sha256: 'cd39bf5e5520b2b5d52b27d8d19b313d78d6333d829afeb023b7308cb33e52fb',
    },
    'area-model/model.json': {
      size: 27_328,
      sha256: '01872657918ff815cdd8b4477a8ef9990f7586346959fac2f2bf23feab28e32c',
    },
    'area-model/group1-shard1of2.bin': {
      size: 4_194_304,
      sha256: '6f4d51a0f0d37b334d683adb3f9ce428351878a65346b9dc70d769bf18590d4a',
    },
    'area-model/group1-shard2of2.bin': {
      size: 2_864_028,
      sha256: '938af90ceff896d8bd885061430916cf54900ff6b6d0de8c3e86d2dd3360abf2',
    },
    'labels/en_us.txt': {
      size: 259_740,
      sha256: 'b50b77b7c3dfe40cd637e8cccdca0173a0a4ddee8867b830ff3c1a566f477f16',
    },
    'labels/es.txt': {
      size: 256_846,
      sha256: '1c5fa15c8df7bfc32ce783a738a87d4b44445b59ef8c4d70f05f5b159c996da9',
    },
  },
}

export const BIRDNET_FILE_LIST = Object.keys(BIRDNET_MANIFEST.files)

export const BIRDNET_TOTAL_BYTES = Object.values(BIRDNET_MANIFEST.files).reduce(
  (sum, entry) => sum + entry.size,
  0,
)
