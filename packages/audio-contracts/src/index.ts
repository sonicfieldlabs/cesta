import type { IsoDateTime, StableId } from '@cesta/domain'

export type JobType =
  | 'hash_asset'
  | 'extract_metadata'
  | 'validate_audio'
  | 'generate_preview'
  | 'generate_waveform_peaks'
  | 'generate_spectrogram'
  | 'analyze_loudness'
  | 'render_edit_recipe'
  | 'write_sidecar'
  | 'export_item'
  | 'export_project'
  | 'verify_checksums'
  | 'rebuild_search_index'

export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

export interface JobProgress {
  completed: number
  total?: number
  unit: 'bytes' | 'steps' | 'items' | 'percent'
  message?: string
}

export interface ProcessingJob<TPayload = Record<string, unknown>> {
  id: StableId
  type: JobType
  resourceIds: StableId[]
  state: JobState
  payload: TPayload
  progress?: JobProgress
  attemptCount: number
  errorCode?: string
  errorMessage?: string
  toolVersions: Record<string, string>
  outputArtifactIds: StableId[]
  createdAt: IsoDateTime
  startedAt?: IsoDateTime
  completedAt?: IsoDateTime
}

export interface AudioInspectionResult {
  assetId: StableId
  normalized: Record<string, unknown>
  rawFfprobe: Record<string, unknown>
  rawMediaInfo: Record<string, unknown>
  warnings: string[]
}
