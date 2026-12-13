import { buildLocationFromPicker } from '../map/mapPickerUtils.js'
import { createStableId, type Locale, type Location } from '@cesta/domain'
import { publicGeometryFor } from '@cesta/geospatial'
import type { NewItemFormValue } from './CreateItemDialog.js'
import { translate } from '@cesta/i18n'

export function captureLocations(
  value: NewItemFormValue,
  now: string,
  locale: Locale = 'en',
): Location[] {
  const roles: Location['role'][] =
    value.mode === 'both'
      ? ['capture', 'listening']
      : [value.mode === 'recording' ? 'capture' : 'listening']
  const effectivePrivacy =
    value.visibility === 'private' ? 'hidden' : (value.locationPrivacy ?? 'blurred')
  if (value.picker) {
    const picker = value.picker
    return roles.map((role) => ({
      ...buildLocationFromPicker(
        {
          ...picker,
          role,
          label: value.place || picker.label || translate(locale, 'capturedLocation'),
          privacy:
            value.visibility === 'private' ? 'hidden' : (value.locationPrivacy ?? picker.privacy),
        },
        undefined,
        now,
      ),
      createdAt: picker.capturedAt ?? now,
    }))
  }
  const geometry = value.coordinates
    ? {
        type: 'Point' as const,
        coordinates: [value.coordinates.longitude, value.coordinates.latitude] as [number, number],
      }
    : undefined
  const privacy = effectivePrivacy
  const fallbackLabel = translate(locale, 'capturedLocation')
  return roles.map((role) => {
    const base: Location = {
      id: createStableId(),
      role,
      label: value.place || fallbackLabel,
      source: value.coordinates ? 'device' : 'manual',
      privacy,
      ...(geometry
        ? {
            geometry,
            accuracyM: Number.isFinite(value.coordinates!.accuracyM)
              ? value.coordinates!.accuracyM
              : undefined,
          }
        : {}),
      createdAt: value.coordinates?.capturedAt ?? now,
      updatedAt: now,
    }
    const publicGeometry = geometry ? publicGeometryFor(base) : undefined
    return publicGeometry ? { ...base, publicGeometry } : base
  })
}
