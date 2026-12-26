import { MapPin, Plus } from 'lucide-react'
import { projectedItemPlace } from './itemAudience.js'
import type { Item, Locale, Location, ProjectTemplate, StableId } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { MapPicker } from '../map/MapPicker.js'
import type { MapPickerValue } from '../map/mapPickerUtils.js'
import { formatCoordinates } from '../map/placeSearch.js'
import { locationPrivacyText, locationRoleText, locationSourceText } from './itemEditorLabels.js'

export interface ItemMapTabProps {
  item: Item
  template?: ProjectTemplate
  archiveItems?: Item[]
  locale: Locale
  editingLocationId: string | null
  locationDraft: MapPickerValue | null
  savingLocation: boolean
  readOnly?: boolean
  locationNotice: string
  onStartAdd: () => void
  onStartEdit: (location: Location) => void
  onRemove: (locationId: StableId) => void
  onChangeDraft: (next: MapPickerValue) => void
  onCancelDraft: () => void
  onSaveDraft: () => void
}

export function ItemMapTab({
  item,
  template,
  archiveItems,
  locale,
  editingLocationId,
  locationDraft,
  savingLocation,
  readOnly,
  locationNotice,
  onStartAdd,
  onStartEdit,
  onRemove,
  onChangeDraft,
  onCancelDraft,
  onSaveDraft,
}: ItemMapTabProps) {
  return (
    <section className="editor-section">
      <div className="section-heading">
        <div>
          <h2>{translate(locale, 'map')}</h2>
          <span>{translate(locale, 'exactLocationProtected')}</span>
        </div>
        <button className="button button--quiet" type="button" onClick={onStartAdd}>
          <Plus aria-hidden="true" />
          {translate(locale, 'addLocation')}
        </button>
      </div>

      {editingLocationId && locationDraft && (
        <div className="location-editor-panel">
          <MapPicker
            key={editingLocationId}
            value={locationDraft}
            locale={locale}
            archiveItems={archiveItems ?? [item]}
            publicOnly={item.locations.some(
              (location) =>
                location.id === editingLocationId &&
                !location.geometry &&
                location.publicGeometry !== undefined,
            )}
            onChange={onChangeDraft}
          />
          <div className="location-editor-panel__actions">
            <button className="button button--quiet" type="button" onClick={onCancelDraft}>
              {translate(locale, 'cancel')}
            </button>
            <button
              className="button button--primary"
              type="button"
              disabled={readOnly || savingLocation}
              onClick={onSaveDraft}
            >
              {savingLocation ? translate(locale, 'saving') : translate(locale, 'saveLocation')}
            </button>
          </div>
        </div>
      )}

      {locationNotice && (
        <p className="boundary-note" role="status">
          {locationNotice}
        </p>
      )}
      <div className="location-comparison">
        {item.locations.length === 0 ? (
          <p>{translate(locale, 'noLocationAsserted')}</p>
        ) : (
          item.locations.map((location) => {
            const place = projectedItemPlace(item, location, template)
            return (
              <article key={location.id}>
                <MapPin aria-hidden="true" />
                <div>
                  <h3>{location.label}</h3>
                  <p>
                    {locationRoleText(location.role, locale)} ·{' '}
                    {locationSourceText(location.source, locale)} ·{' '}
                    {locationPrivacyText(location.privacy, locale)}
                    {location.municipality ? ` · ${location.municipality}` : ''}
                  </p>
                  <div className="location-card-actions">
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => onStartEdit(location)}
                    >
                      {translate(locale, 'editOnMap')}
                    </button>
                    <button
                      className="text-button"
                      type="button"
                      disabled={readOnly}
                      onClick={() => onRemove(location.id)}
                    >
                      {translate(locale, 'remove')}
                    </button>
                  </div>
                </div>
                <dl>
                  <div>
                    <dt>{translate(locale, 'exactGeometry')}</dt>
                    <dd>
                      {location.geometry?.type === 'Point'
                        ? formatCoordinates(
                            location.geometry.coordinates[1],
                            location.geometry.coordinates[0],
                          )
                        : location.geometry
                          ? location.geometry.type
                          : translate(locale, 'none')}
                    </dd>
                  </div>
                  <div>
                    <dt>{translate(locale, 'publicGeometry')}</dt>
                    <dd>
                      {place?.geometry.type === 'Point'
                        ? formatCoordinates(
                            place.geometry.coordinates[1],
                            place.geometry.coordinates[0],
                          )
                        : place
                          ? `${place.geometry.type} (${locationPrivacyText(place.privacy, locale)})`
                          : translate(locale, 'hidden')}
                      {!place && <small> · {translate(locale, 'placeWithheldByPolicy')}</small>}
                    </dd>
                  </div>
                </dl>
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}
