import { describe, expect, it } from 'vitest'
import type { Item, LocationPrivacy } from '@cesta/domain'
import { itemsToFeatureCollection, strictestLocationPrivacy } from '@cesta/geospatial'
import { cloneSeedItems } from '@cesta/testing'
import {
  createPublicItemProjection,
  projectLocationsGeoJson,
  publicLocationsGeoJson,
} from '../src/index.js'

const policies: LocationPrivacy[] = ['exact', 'blurred', 'area_only', 'hidden']

describe('public location output matrix', () => {
  for (const locationPrivacy of policies) {
    for (const itemPolicy of policies) {
      it(`${locationPrivacy} location with ${itemPolicy} Item policy`, () => {
        const source = cloneSeedItems().find((item) =>
          item.locations.some((location) => location.geometry?.type === 'Point'),
        )!
        const original = source.locations.find((location) => location.geometry?.type === 'Point')!
        const sensitive = 'PRIVATE ADDRESS 123 FRONT DOOR -75.786123, 5.793456'
        const location = {
          ...original,
          label: sensitive,
          municipality: sensitive,
          administrativeArea: sensitive,
          accuracyM: 3,
          altitudeM: 1234,
          privacy: locationPrivacy,
        }
        const item: Item = {
          ...source,
          status: 'published',
          visibility: 'public',
          locations: [location],
          rights: {
            ...source.rights,
            consentStatus: 'granted',
            publicationAllowed: true,
            publicLocationPolicy: itemPolicy,
          },
        }
        const effective = strictestLocationPrivacy(locationPrivacy, itemPolicy)
        const projection = createPublicItemProjection(item)
        const tabular = projectLocationsGeoJson([item], 'public')
        const map = itemsToFeatureCollection([item], 'public')
        const staticGeoJson = publicLocationsGeoJson([projection])
        const outputs = [
          projection.locations,
          tabular.features,
          map.features,
          staticGeoJson.features,
        ]
        if (effective === 'hidden') {
          outputs.forEach((output) => expect(output).toHaveLength(0))
          return
        }
        outputs.forEach((output) => expect(output).toHaveLength(1))
        if (effective === 'exact') {
          expect(projection.locations[0]?.label).toBe(sensitive)
          expect(tabular.features[0]?.geometry).toEqual(original.geometry)
        } else {
          for (const output of outputs) {
            const serialized = JSON.stringify(output)
            expect(serialized).not.toContain(sensitive)
            expect(serialized).not.toContain('accuracy_m')
            expect(serialized).not.toContain('altitude_m')
            expect(serialized).not.toContain('-75.786123')
          }
          expect(projection.locations[0]?.label).toBe('Generalized location')
          expect(tabular.features[0]?.geometry).toEqual(projection.locations[0]?.publicGeometry)
          expect(map.features[0]?.geometry).toEqual(projection.locations[0]?.publicGeometry)
        }
      })
    }
  }
})
