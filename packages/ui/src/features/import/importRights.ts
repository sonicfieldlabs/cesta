import {
  applyActivityInheritance,
  createItemDraft,
  DEFAULT_LICENSE,
  type Activity,
  type Item,
  type RightsRecord,
} from '@cesta/domain'
import type { IngestRequest } from '@cesta/client'

/** The drawer has no consent or publication controls. Only the Item editor can authorize a grant. */
export function audioImportRequest(
  request: Omit<IngestRequest, 'rights' | 'target'> & { title: string },
  rightsHolder: string,
  policy: RightsRecord['publicLocationPolicy'],
  activity?: Activity,
): IngestRequest {
  const rights: RightsRecord = {
    rightsHolder,
    license: DEFAULT_LICENSE,
    consentStatus: 'pending',
    sensitivity: 'normal',
    publicationAllowed: false,
    machineProcessingAllowed: false,
    downloadPolicy: 'none',
    publicLocationPolicy: policy,
  }
  if (!activity) return { ...request, rights }
  const draft = createItemDraft({ ...request, rights, createdByActorId: request.recordistActorId })
  const inherited = applyActivityInheritance(draft, activity, draft.revision)
  return { ...request, rights: inherited.rights, visibility: inherited.visibility }
}

/** Older imports could carry positive Activity defaults with no individual approval. */
export function needsImportRightsReview(item: Item) {
  if (!item.activityId || !item.audioAssets.length || !('cesta:derivatives' in item.customFields))
    return false
  function unconfirmed(field: keyof RightsRecord) {
    const entry = item.provenance['/rights/' + field]
    return entry?.source !== 'user' || !entry.actorId || !entry.acceptedByUser
  }
  return (
    (item.rights.publicationAllowed && unconfirmed('publicationAllowed')) ||
    (item.rights.machineProcessingAllowed && unconfirmed('machineProcessingAllowed')) ||
    (['granted', 'not_required'].includes(item.rights.consentStatus) &&
      unconfirmed('consentStatus')) ||
    (item.rights.downloadPolicy === 'public_original' && unconfirmed('downloadPolicy'))
  )
}
