import {
  situatedLocalInputValue,
  situatedFromLocal,
  localDateTimeString,
  type CaptureEvent,
  type StableId,
  type Locale,
  type updateCaptureEvent,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
type CaptureDraft = {
  captureLocal: string
  recordistId: StableId
  recorder: string
  microphones: string
  fieldContext: string
}
export function stringField(value: Record<string, unknown> | undefined, key: string): string {
  const candidate = value?.[key]
  return typeof candidate === 'string' ? candidate : ''
}

export function captureHasChanges(
  captureEvent: CaptureEvent | undefined,
  actorId: StableId,
  { captureLocal, recordistId, recorder, microphones, fieldContext }: CaptureDraft,
) {
  return (
    captureLocal !== situatedLocalInputValue(captureEvent?.startedAt) ||
    recordistId !== (captureEvent?.recordistIdentityIds[0] ?? actorId) ||
    recorder !== stringField(captureEvent?.equipment, 'recorder') ||
    microphones !== stringField(captureEvent?.equipment, 'microphones') ||
    fieldContext !== (captureEvent?.fieldContext ?? '')
  )
}
export function capturePatch(
  captureEvent: CaptureEvent,
  actorId: StableId,
  { captureLocal, recordistId, recorder, microphones, fieldContext }: CaptureDraft,
  locale: Locale,
) {
  const patch: Parameters<typeof updateCaptureEvent>[2] = {}
  if (captureLocal !== situatedLocalInputValue(captureEvent.startedAt)) {
    const time = situatedFromLocal(captureLocal, captureEvent.startedAt?.timeZone)
    if (
      captureLocal &&
      (!time?.utc ||
        localDateTimeString(new Date(time.utc), time.timeZone).slice(0, 16) !==
          captureLocal.slice(0, 16))
    )
      throw new Error(translate(locale, 'invalidWallTime'))
    patch.startedAt = time
      ? { ...time, ...(captureEvent.startedAt?.raw ? { raw: captureEvent.startedAt.raw } : {}) }
      : undefined
  }
  if (recordistId !== (captureEvent.recordistIdentityIds[0] ?? actorId))
    patch.recordistIdentityIds = [
      ...new Set([recordistId, ...captureEvent.recordistIdentityIds.slice(1)]),
    ]
  const equipment = { ...captureEvent.equipment }
  if (recorder !== stringField(captureEvent.equipment, 'recorder'))
    equipment.recorder = recorder.trim()
  if (microphones !== stringField(captureEvent.equipment, 'microphones'))
    equipment.microphones = microphones.trim()
  if (JSON.stringify(equipment) !== JSON.stringify(captureEvent.equipment ?? {}))
    patch.equipment = equipment
  if (fieldContext !== (captureEvent.fieldContext ?? '')) patch.fieldContext = fieldContext
  return patch
}
export function editorDirty(metadata: boolean, recipe: boolean, location: boolean) {
  return metadata || recipe || location
}
