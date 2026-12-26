import { Copy, ShieldCheck } from 'lucide-react'
import {
  isLicenseId,
  LICENSE_IDS,
  licenseLabel,
  type DownloadPolicy,
  type Item,
  type Locale,
  type LocationPrivacy,
  type Sensitivity,
} from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { locationPrivacyText } from './itemEditorLabels.js'

export interface ItemRightsTabProps {
  locale: Locale
  rightsHolder: string
  onRightsHolderChange: (value: string) => void
  license: string
  onLicenseChange: (value: string) => void
  customLicenseOpen: boolean
  onCustomLicenseOpenChange: (open: boolean) => void
  consentStatus: Item['rights']['consentStatus']
  onConsentStatusChange: (status: Item['rights']['consentStatus']) => void
  sensitivity: Sensitivity
  onSensitivityChange: (sensitivity: Sensitivity) => void
  publicLocationPolicy: LocationPrivacy
  onPublicLocationPolicyChange: (policy: LocationPrivacy) => void
  downloadPolicy: DownloadPolicy | ''
  onDownloadPolicyChange: (policy: DownloadPolicy | '') => void
  publicationAllowed: boolean
  onPublicationAllowedChange: (allowed: boolean) => void
  machineProcessingAllowed: boolean
  onMachineProcessingAllowedChange: (allowed: boolean) => void
  rightsNotes: string
  onRightsNotesChange: (value: string) => void
  onCopyCredit: () => void
  privateCredit?: string
  onCopyPrivateCredit?: () => void
}

export function ItemRightsTab({
  locale,
  rightsHolder,
  onRightsHolderChange,
  license,
  onLicenseChange,
  customLicenseOpen,
  onCustomLicenseOpenChange,
  consentStatus,
  onConsentStatusChange,
  sensitivity,
  onSensitivityChange,
  publicLocationPolicy,
  onPublicLocationPolicyChange,
  downloadPolicy,
  onDownloadPolicyChange,
  publicationAllowed,
  onPublicationAllowedChange,
  machineProcessingAllowed,
  onMachineProcessingAllowedChange,
  rightsNotes,
  onRightsNotesChange,
  onCopyCredit,
  privateCredit,
  onCopyPrivateCredit,
}: ItemRightsTabProps) {
  return (
    <section className="editor-section rights-sheet">
      <div className="section-heading">
        <h2>{translate(locale, 'rights')}</h2>
        <button className="button button--quiet" type="button" onClick={onCopyCredit}>
          <Copy aria-hidden="true" /> {translate(locale, 'copyCredit')}
        </button>
      </div>
      <div className="rights-summary">
        <ShieldCheck aria-hidden="true" />
        <div>
          <strong>{translate(locale, 'reviewRequired')}</strong>
          <p>{translate(locale, 'rightsReviewNote')}</p>
        </div>
      </div>
      <div className="rights-edit-grid">
        <label className="field">
          <span>{translate(locale, 'rightsHolder')}</span>
          <input
            value={rightsHolder}
            onChange={(event) => onRightsHolderChange(event.target.value)}
            placeholder={translate(locale, 'rightsHolderPlaceholder')}
          />
        </label>
        <label className="field">
          <span>{translate(locale, 'license')}</span>
          <select
            value={!customLicenseOpen && isLicenseId(license) ? license : '__custom__'}
            onChange={(event) => {
              if (event.target.value === '__custom__') {
                onCustomLicenseOpenChange(true)
                if (isLicenseId(license)) onLicenseChange('')
              } else {
                onCustomLicenseOpenChange(false)
                onLicenseChange(event.target.value)
              }
            }}
          >
            {LICENSE_IDS.map((id) => (
              <option key={id} value={id}>
                {licenseLabel(id, locale)}
              </option>
            ))}
            <option value="__custom__">{translate(locale, 'customLicense')}</option>
          </select>
        </label>
        {(customLicenseOpen || !isLicenseId(license)) && (
          <label className="field">
            <span>{translate(locale, 'itemCustomLicense')}</span>
            <input value={license} onChange={(event) => onLicenseChange(event.target.value)} />
          </label>
        )}
        <label className="field">
          <span>{translate(locale, 'consentStatus')}</span>
          <select
            value={consentStatus}
            onChange={(event) =>
              onConsentStatusChange(event.target.value as Item['rights']['consentStatus'])
            }
          >
            <option value="pending">{translate(locale, 'pending')}</option>
            <option value="granted">{translate(locale, 'granted')}</option>
            <option value="restricted">{translate(locale, 'restricted')}</option>
            <option value="withdrawn">{translate(locale, 'withdrawn')}</option>
            <option value="unknown">{translate(locale, 'unknown')}</option>
            <option value="not_required">{translate(locale, 'notRequired')}</option>
          </select>
        </label>
        <label className="field">
          <span>{translate(locale, 'sensitivity')}</span>
          <select
            value={sensitivity}
            onChange={(event) => onSensitivityChange(event.target.value as Sensitivity)}
          >
            <option value="normal">{translate(locale, 'sensitivityNormal')}</option>
            <option value="personal">{translate(locale, 'sensitivityPersonal')}</option>
            <option value="community">{translate(locale, 'sensitivityCommunity')}</option>
            <option value="ecological">{translate(locale, 'sensitivityEcological')}</option>
            <option value="confidential">{translate(locale, 'sensitivityConfidential')}</option>
          </select>
        </label>
        <label className="field">
          <span>{translate(locale, 'publicLocation')}</span>
          <select
            value={publicLocationPolicy}
            onChange={(event) =>
              onPublicLocationPolicyChange(event.target.value as LocationPrivacy)
            }
          >
            <option value="hidden">{locationPrivacyText('hidden', locale)}</option>
            <option value="area_only">{locationPrivacyText('area_only', locale)}</option>
            <option value="blurred">{locationPrivacyText('blurred', locale)}</option>
            <option value="exact">{locationPrivacyText('exact', locale)}</option>
          </select>
        </label>
        <label className="field">
          <span>{translate(locale, 'downloadPolicy')}</span>
          <select
            value={downloadPolicy}
            onChange={(event) => onDownloadPolicyChange(event.target.value as DownloadPolicy | '')}
          >
            <option value="">{translate(locale, 'unspecified')}</option>
            <option value="public_original">{translate(locale, 'downloadPublicOriginal')}</option>
            <option value="pool_only">{translate(locale, 'downloadPoolOnly')}</option>
            <option value="preview_only">{translate(locale, 'downloadPreviewOnly')}</option>
            <option value="none">{translate(locale, 'downloadNone')}</option>
          </select>
        </label>
      </div>
      <div className="rights-toggles">
        <label className="rights-toggle">
          <input
            type="checkbox"
            checked={publicationAllowed}
            onChange={(event) => onPublicationAllowedChange(event.target.checked)}
          />
          <span>{translate(locale, 'publicationAllowed')}</span>
        </label>
        <label className="rights-toggle">
          <input
            type="checkbox"
            checked={machineProcessingAllowed}
            onChange={(event) => onMachineProcessingAllowedChange(event.target.checked)}
          />
          <span>{translate(locale, 'machineProcessing')}</span>
        </label>
      </div>
      {privateCredit && onCopyPrivateCredit && (
        <details>
          <summary>{translate(locale, 'privateCreditPreview')}</summary>
          <p>{translate(locale, 'privateCreditWarning')}</p>
          <p>{privateCredit}</p>
          <button type="button" className="button button--quiet" onClick={onCopyPrivateCredit}>
            <Copy aria-hidden="true" /> {translate(locale, 'copyPrivateCredit')}
          </button>
        </details>
      )}
      <label className="field field--wide">
        <span>{translate(locale, 'rightsNotes')}</span>
        <textarea
          rows={3}
          value={rightsNotes}
          onChange={(event) => onRightsNotesChange(event.target.value)}
        />
      </label>
    </section>
  )
}
