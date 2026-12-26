import { createRandomUuid } from '../../utils.js'
import { CUSTOM_EXERCISES_STORAGE_KEY as key, validateExercise } from './customExercisesStore.js'

const prefix = `${key}.quarantine.`
type ExerciseCopy = { key: string; raw: string }

/** Snapshot keys before removing any copies so storage indices never shift during enumeration. */
export function exerciseCopyKeys(storage: Storage) {
  const keys: string[] = []
  for (let index = 0; index < storage.length; index++) {
    const copyKey = storage.key(index)
    if (copyKey?.startsWith(prefix)) keys.push(copyKey)
  }
  return keys
}

/** Keep the original valid entries, including any fields newer than this reader. */
function inspect(raw: string) {
  let entries: unknown
  try {
    entries = JSON.parse(raw)
  } catch {
    entries = null
  }
  if (!Array.isArray(entries)) return { raw, rejected: null, retained: '[]' }
  const rejected: { position: number; id?: string }[] = []
  const keep = entries.filter((entry: unknown, index) => {
    if (validateExercise(entry).ok) return true
    const id = entry && typeof entry === 'object' && 'id' in entry && entry.id
    rejected.push({ position: index + 1, ...(typeof id === 'string' ? { id } : {}) })
    return false
  })
  return { raw, rejected, retained: JSON.stringify(keep) }
}

export function exerciseRecovery() {
  try {
    const storage = window.localStorage
    const stored = storage.getItem(key)
    const active = inspect(stored ?? '[]')
    const copies: (ExerciseCopy & { canUndo: boolean })[] = []
    for (const copyKey of exerciseCopyKeys(storage)) {
      const raw = storage.getItem(copyKey)
      if (raw !== null)
        copies.push({ key: copyKey, raw, canUndo: inspect(raw).retained === stored })
    }
    return { damaged: active.rejected?.length === 0 ? undefined : active, copies }
  } catch {
    return undefined
  }
}

/** Copy and verify before changing the active list. An interruption may leave both copies. */
export function quarantineExercises(raw: string) {
  const storage = window.localStorage
  const active = inspect(raw)
  if (active.rejected?.length === 0 || storage.getItem(key) !== raw) throw new Error()
  const existing = exerciseRecovery()?.copies.find((copy) => copy.raw === raw)
  const copyKey = existing?.key ?? prefix + createRandomUuid()
  if (!existing) storage.setItem(copyKey, raw)
  if (storage.getItem(copyKey) !== raw || storage.getItem(key) !== raw) throw new Error()
  storage.setItem(key, active.retained)
  if (storage.getItem(key) !== active.retained) throw new Error()
}

export function undoExerciseQuarantine(copy: ExerciseCopy) {
  const storage = window.localStorage
  if (
    !copy.key.startsWith(prefix) ||
    storage.getItem(copy.key) !== copy.raw ||
    storage.getItem(key) !== inspect(copy.raw).retained
  )
    throw new Error()
  storage.setItem(key, copy.raw)
  if (storage.getItem(key) !== copy.raw) throw new Error()
  storage.removeItem(copy.key)
}
