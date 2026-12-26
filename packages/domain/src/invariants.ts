import { createStableId } from './ids.js'
import { EQ_MAX_PEAKING_BANDS } from './types.js'
import type {
  Activity,
  Annotation,
  AudioAsset,
  BulkMetadataChanges,
  CaptureEvent,
  CreateItemInput,
  DerivedItemKind,
  EditOperation,
  EditRecipe,
  EditRecipeOutput,
  ItemReadinessIssue,
  ItemReadinessPhase,
  Item,
  ItemStatus,
  ListeningRecord,
  MediaAttachment,
  MetadataFieldKey,
  MetadataTemplateField,
  GeoJsonGeometry,
  Location,
  Project,
  ProjectTemplate,
  ProvenanceEntry,
  RightsRecord,
  SpatialGeometryScope,
  StableId,
} from './types.js'

const SHA256_PATTERN = /^[a-f0-9]{64}$/i

type Position = [number, number]

function geometryPositions(geometry: GeoJsonGeometry): Position[] {
  switch (geometry.type) {
    case 'Point':
      return [geometry.coordinates]
    case 'LineString':
      return geometry.coordinates
    case 'Polygon':
      return geometry.coordinates.flat()
    case 'MultiPolygon':
      return geometry.coordinates.flat(2)
  }
}

function isPosition(position: Position): boolean {
  const [longitude, latitude] = position
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
  )
}

function samePosition(left: Position, right: Position): boolean {
  return left[0] === right[0] && left[1] === right[1]
}

function geometryIssues(location: Location, geometry: GeoJsonGeometry, label: string): string[] {
  const issues: string[] = []
  const positions = geometryPositions(geometry)
  if (positions.some((position) => !isPosition(position))) {
    issues.push(`Location ${location.id} ${label} contains coordinates outside WGS84 bounds.`)
  }
  if (geometry.type === 'LineString' && geometry.coordinates.length < 2) {
    issues.push(`Location ${location.id} ${label} route needs at least two positions.`)
  }
  const polygons =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : []
  for (const polygon of polygons) {
    if (polygon.length === 0) {
      issues.push(`Location ${location.id} ${label} polygon needs at least one ring.`)
      continue
    }
    for (const ring of polygon) {
      if (ring.length < 4 || !samePosition(ring[0]!, ring.at(-1)!)) {
        issues.push(
          `Location ${location.id} ${label} polygon rings need four positions and must be closed.`,
        )
      }
    }
  }
  return issues
}

function geometryBbox(geometry: GeoJsonGeometry): [number, number, number, number] {
  return geometryPositions(geometry).reduce<[number, number, number, number]>(
    (bbox, [longitude, latitude]) => [
      Math.min(bbox[0], longitude),
      Math.min(bbox[1], latitude),
      Math.max(bbox[2], longitude),
      Math.max(bbox[3], latitude),
    ],
    [Infinity, Infinity, -Infinity, -Infinity],
  )
}

export class DomainInvariantError extends Error {
  override readonly name = 'DomainInvariantError'

  constructor(
    message: string,
    readonly issues: string[],
  ) {
    super(message)
  }
}

export class RevisionConflictError extends Error {
  override readonly name = 'RevisionConflictError'

  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`Revision conflict: expected ${expected}, received ${actual}`)
  }
}

const defaultTemplateFields: MetadataTemplateField[] = [
  {
    key: 'title',
    label: { en: 'Title', es: 'Título' },
    helpText: {
      en: 'A filename may stand in while the record is a draft.',
      es: 'El nombre del archivo puede usarse mientras el registro sea borrador.',
    },
    visible: true,
    requirement: 'submission',
    editableBy: 'participant',
  },
  {
    key: 'activityId',
    label: { en: 'Activity', es: 'Actividad' },
    visible: true,
    requirement: 'optional',
    editableBy: 'participant',
  },
  {
    key: 'municipality',
    label: { en: 'Municipality', es: 'Municipio' },
    visible: true,
    requirement: 'optional',
    editableBy: 'participant',
  },
  {
    key: 'tags',
    label: { en: 'Tags', es: 'Etiquetas' },
    visible: true,
    requirement: 'optional',
    editableBy: 'participant',
  },
  {
    key: 'license',
    label: { en: 'License', es: 'Licencia' },
    visible: true,
    requirement: 'submission',
    editableBy: 'coordinator',
  },
  {
    key: 'consentStatus',
    label: { en: 'Consent status', es: 'Estado del consentimiento' },
    visible: true,
    requirement: 'submission',
    editableBy: 'coordinator',
  },
  {
    key: 'rightsHolder',
    label: { en: 'Rights holder', es: 'Titular de derechos' },
    visible: true,
    requirement: 'publication',
    editableBy: 'coordinator',
  },
]

export function createDefaultProjectTemplate(
  projectId: StableId,
  createdByUserId: StableId,
  now = new Date(),
): ProjectTemplate {
  const timestamp = now.toISOString()
  return {
    id: createStableId(now.getTime()),
    projectId,
    name: { en: 'Project record', es: 'Registro del proyecto' },
    fields: structuredClone(defaultTemplateFields),
    allowedGeometryTypes: ['Point', 'LineString', 'Polygon', 'MultiPolygon'],
    defaultLocationPrivacy: 'hidden',
    publicationRequiresConsent: true,
    publicationRequiresRightsHolder: true,
    createdByUserId,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

function hasBilingualText(value: { en?: string; es?: string }): boolean {
  return Boolean(value.en?.trim() && value.es?.trim())
}

export function collectProjectTemplateIssues(template: ProjectTemplate): string[] {
  const issues: string[] = []
  if (!hasBilingualText(template.name)) {
    issues.push('The template name requires both English and Spanish labels.')
  }
  if (template.fields.length === 0) issues.push('A project template needs at least one field.')
  if (template.allowedGeometryTypes.length === 0) {
    issues.push('A project template needs at least one allowed geometry type.')
  }
  const keys = new Set<MetadataFieldKey>()
  for (const field of template.fields) {
    if (keys.has(field.key)) issues.push(`Template field ${field.key} is duplicated.`)
    keys.add(field.key)
    if (!hasBilingualText(field.label)) {
      issues.push(`Template field ${field.key} requires English and Spanish labels.`)
    }
    if (field.helpText && !hasBilingualText(field.helpText)) {
      issues.push(`Template field ${field.key} help text requires English and Spanish labels.`)
    }
    if (field.requirement !== 'optional' && !field.visible) {
      issues.push(`Required template field ${field.key} must remain visible.`)
    }
    if (field.vocabulary) {
      const values = new Set<string>()
      for (const entry of field.vocabulary) {
        const value = entry.value.trim()
        if (!value) issues.push(`Template field ${field.key} has an empty vocabulary value.`)
        if (values.has(value)) {
          issues.push(`Template field ${field.key} repeats vocabulary value ${value}.`)
        }
        values.add(value)
        if (!hasBilingualText(entry.label)) {
          issues.push(
            `Vocabulary value ${entry.value || '(empty)'} for ${field.key} requires bilingual labels.`,
          )
        }
      }
    }
  }
  return issues
}

export function assertValidProjectTemplate(template: ProjectTemplate): ProjectTemplate {
  const issues = collectProjectTemplateIssues(template)
  if (issues.length > 0) {
    throw new DomainInvariantError('The Project Template violates Cesta domain invariants.', issues)
  }
  return template
}

function metadataFieldValue(item: Item, key: MetadataFieldKey): unknown {
  switch (key) {
    case 'title':
      return item.title
    case 'summary':
      return item.summary
    case 'activityId':
      return item.activityId
    case 'eventDate':
      return (
        item.captureEvents.find((event) => event.startedAt)?.startedAt ??
        item.listeningRecords.find((record) => record.listenedAt)?.listenedAt ??
        item.customFields['cesta:activityStartsAt']
      )
    case 'place':
      return (
        item.locations.find((location) => location.label.trim())?.label ??
        item.customFields['cesta:activityPlace']
      )
    case 'municipality':
      return (
        item.locations.find((location) => location.municipality?.trim())?.municipality ??
        item.customFields['cesta:municipality']
      )
    case 'tags':
      return item.tags
    case 'visibility':
      return item.visibility
    case 'rightsHolder':
      return item.rights.rightsHolder
    case 'license':
      return item.rights.license
    case 'consentStatus':
      return item.rights.consentStatus
    case 'sensitivity':
      return item.rights.sensitivity
    case 'publicLocationPolicy':
      return item.rights.publicLocationPolicy
    default:
      return item.customFields[key.slice('custom:'.length)]
  }
}

function isMissingMetadata(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim().length === 0
  if (Array.isArray(value)) return value.length === 0
  return false
}

function requirementApplies(
  requirement: MetadataTemplateField['requirement'],
  phase: ItemReadinessPhase,
): boolean {
  if (requirement === 'optional') return false
  return phase === 'publication' || requirement === 'submission'
}

function readinessIssue(
  phase: ItemReadinessPhase,
  code: string,
  field: ItemReadinessIssue['field'],
  label: ItemReadinessIssue['label'],
  message: string,
): ItemReadinessIssue {
  return { phase, code, field, label, message }
}

export function collectItemReadinessIssues(
  item: Item,
  template: ProjectTemplate,
  phase: ItemReadinessPhase,
): ItemReadinessIssue[] {
  const templateIssues = collectProjectTemplateIssues(template)
  if (templateIssues.length > 0) {
    return templateIssues.map((message) =>
      readinessIssue(
        phase,
        'invalid_project_template',
        'content',
        { en: 'Project template', es: 'Plantilla del proyecto' },
        message,
      ),
    )
  }
  if (template.projectId !== item.projectId) {
    return [
      readinessIssue(
        phase,
        'template_project_mismatch',
        'content',
        { en: 'Project template', es: 'Plantilla del proyecto' },
        'The Project Template belongs to a different Project.',
      ),
    ]
  }

  const issues: ItemReadinessIssue[] = []
  if (!deriveItemKind(item)) {
    issues.push(
      readinessIssue(
        phase,
        'content_required',
        'content',
        { en: 'Audio or listening record', es: 'Audio o registro de escucha' },
        'Add at least one Audio Asset or Listening Record before submission.',
      ),
    )
  }

  for (const field of template.fields) {
    const required = requirementApplies(field.requirement, phase)
    const value = metadataFieldValue(item, field.key)
    if (isMissingMetadata(value)) {
      if (required) {
        issues.push(
          readinessIssue(
            phase,
            'required_field_missing',
            field.key,
            field.label,
            `Required ${phase} field ${field.key} is missing.`,
          ),
        )
      }
      continue
    }
    if (
      required &&
      field.key === 'consentStatus' &&
      ['pending', 'unknown', 'withdrawn'].includes(String(value))
    ) {
      issues.push(
        readinessIssue(
          phase,
          'consent_unresolved',
          field.key,
          field.label,
          `Consent must be granted, not required, or explicitly restricted before ${phase}.`,
        ),
      )
    }
    if (field.vocabulary?.length) {
      const allowed = new Set(field.vocabulary.map((entry) => entry.value))
      const values = Array.isArray(value) ? value : [value]
      const unexpected = values.filter(
        (candidate): candidate is string =>
          typeof candidate === 'string' && !allowed.has(candidate),
      )
      if (unexpected.length > 0) {
        issues.push(
          readinessIssue(
            phase,
            'vocabulary_value_invalid',
            field.key,
            field.label,
            `Value ${unexpected.join(', ')} is outside the configured vocabulary.`,
          ),
        )
      }
    }
  }

  const allowedGeometryTypes = new Set(template.allowedGeometryTypes)
  if (
    item.locations.some(
      (location) =>
        (location.geometry && !allowedGeometryTypes.has(location.geometry.type)) ||
        (location.publicGeometry && !allowedGeometryTypes.has(location.publicGeometry.type)),
    )
  ) {
    issues.push(
      readinessIssue(
        phase,
        'geometry_type_not_allowed',
        'place',
        { en: 'Location', es: 'Ubicación' },
        'One or more locations use geometry disabled by the Project Template.',
      ),
    )
  }

  if (phase === 'publication') {
    if (!item.rights.publicationAllowed) {
      issues.push(
        readinessIssue(
          phase,
          'publication_not_allowed',
          'rights',
          { en: 'Publication permission', es: 'Permiso de publicación' },
          'The rights record does not allow publication.',
        ),
      )
    }
    if (
      (template.publicationRequiresConsent ||
        ['withdrawn', 'restricted'].includes(item.rights.consentStatus)) &&
      !['granted', 'not_required'].includes(item.rights.consentStatus)
    ) {
      issues.push(
        readinessIssue(
          phase,
          'publication_consent_blocked',
          'consentStatus',
          { en: 'Consent status', es: 'Estado del consentimiento' },
          'Publication requires granted consent or an explicit not-required decision.',
        ),
      )
    }
    if (template.publicationRequiresRightsHolder && !item.rights.rightsHolder?.trim()) {
      issues.push(
        readinessIssue(
          phase,
          'publication_rights_holder_missing',
          'rightsHolder',
          { en: 'Rights holder', es: 'Titular de derechos' },
          'Publication requires a named rights holder.',
        ),
      )
    }
    if (item.rights.sensitivity === 'confidential') {
      issues.push(
        readinessIssue(
          phase,
          'publication_confidential',
          'sensitivity',
          { en: 'Sensitivity', es: 'Sensibilidad' },
          'Confidential material cannot be publicly published.',
        ),
      )
    }
  }
  return issues
}

export function assertItemReady(
  item: Item,
  template: ProjectTemplate,
  phase: ItemReadinessPhase,
): Item {
  const readinessIssues = collectItemReadinessIssues(item, template, phase)
  if (readinessIssues.length > 0) {
    throw new DomainInvariantError(
      `The Item is not ready for ${phase}.`,
      readinessIssues.map((issue) => issue.message),
    )
  }
  return item
}

export function deriveItemKind(
  item: Pick<Item, 'audioAssets' | 'listeningRecords' | 'attachments'>,
): DerivedItemKind | undefined {
  const hasAudio = item.audioAssets.length > 0
  const hasListening = item.listeningRecords.length > 0
  const hasMedia = (item.attachments?.length ?? 0) > 0

  const kindsPresent = Number(hasAudio) + Number(hasListening) + Number(hasMedia)
  if (kindsPresent > 1) return 'mixed'
  if (hasAudio) return 'recording'
  if (hasListening) return 'listening'
  if (hasMedia) return 'media'
  return undefined
}

export function collectItemIssues(item: Item): string[] {
  const issues: string[] = []
  const actualKind = deriveItemKind(item)
  const recipes = item.editRecipes ?? []
  const assetsById = new Map(item.audioAssets.map((asset) => [asset.id, asset]))
  const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]))

  if (item.status !== 'draft' && actualKind === undefined) {
    issues.push(
      'A non-draft Item must contain at least one Audio Asset, Listening Record, or Media Attachment.',
    )
  }

  if (actualKind !== item.derivedKind) {
    issues.push('The cached derived Item kind does not match its related records.')
  }

  const attachments = item.attachments ?? []
  const relatedRecordGroups: ReadonlyArray<[string, ReadonlyArray<{ id: StableId }>]> = [
    ['Audio Asset', item.audioAssets],
    ['Media Attachment', attachments],
    ['Location', item.locations],
    ['Capture Event', item.captureEvents],
    ['Listening Record', item.listeningRecords],
  ]
  for (const [label, entries] of relatedRecordGroups) {
    const seen = new Set<StableId>()
    for (const entry of entries) {
      if (seen.has(entry.id)) issues.push(`${label} ${entry.id} is repeated.`)
      seen.add(entry.id)
    }
  }

  if (new Set(item.tags).size !== item.tags.length) {
    issues.push('Item tags must be unique.')
  }

  for (const location of item.locations) {
    if (location.geometry)
      issues.push(...geometryIssues(location, location.geometry, 'exact geometry'))
    if (location.publicGeometry) {
      issues.push(...geometryIssues(location, location.publicGeometry, 'public geometry'))
    }
    if (location.bbox) {
      const [west, south, east, north] = location.bbox
      if (
        ![west, south, east, north].every(Number.isFinite) ||
        west < -180 ||
        east > 180 ||
        south < -90 ||
        north > 90 ||
        west > east ||
        south > north
      ) {
        issues.push(`Location ${location.id} has an invalid bounding box.`)
      }
    }
  }

  for (const asset of item.audioAssets) {
    if (asset.itemId !== item.id) {
      issues.push(`Audio Asset ${asset.id} points to a different Item.`)
    }
    if (!SHA256_PATTERN.test(asset.sha256)) {
      issues.push(`Audio Asset ${asset.id} must preserve a complete SHA-256 checksum.`)
    }
    if (asset.sourceAssetId === asset.id) {
      issues.push(`Audio Asset ${asset.id} cannot derive from itself.`)
    }
    if (asset.role === 'edited_derivative' && (!asset.sourceAssetId || !asset.editRecipeId)) {
      issues.push(
        `Edited derivative ${asset.id} must attribute both its source Asset and Edit Recipe.`,
      )
    }
    if (asset.editRecipeId) {
      const recipe = recipesById.get(asset.editRecipeId)
      if (!recipe) {
        issues.push(`Audio Asset ${asset.id} references an Edit Recipe outside the Item.`)
      } else if (asset.role !== 'edited_derivative') {
        issues.push(`Audio Asset ${asset.id} with an Edit Recipe must be an edited derivative.`)
      } else if (asset.sourceAssetId !== recipe.sourceAssetId) {
        issues.push(`Audio Asset ${asset.id} and its Edit Recipe disagree on their source Asset.`)
      }
    }
  }

  let coverCount = 0
  for (const attachment of attachments) {
    if (attachment.itemId !== item.id) {
      issues.push(`Media Attachment ${attachment.id} points to a different Item.`)
    }
    if (!SHA256_PATTERN.test(attachment.sha256)) {
      issues.push(`Media Attachment ${attachment.id} must preserve a complete SHA-256 checksum.`)
    }
    if (!Number.isSafeInteger(attachment.fileSizeBytes) || attachment.fileSizeBytes < 0) {
      issues.push(`Media Attachment ${attachment.id} has an invalid file size.`)
    }
    if (!Number.isSafeInteger(attachment.order) || attachment.order < 0) {
      issues.push(`Media Attachment ${attachment.id} order must be a non-negative integer.`)
    }
    if (
      (attachment.width !== undefined &&
        (!Number.isSafeInteger(attachment.width) || attachment.width <= 0)) ||
      (attachment.height !== undefined &&
        (!Number.isSafeInteger(attachment.height) || attachment.height <= 0))
    ) {
      issues.push(`Media Attachment ${attachment.id} dimensions must be positive integers.`)
    }
    if (attachment.isCover) coverCount += 1
  }
  if (coverCount > 1) {
    issues.push(`Item ${item.id} cannot mark more than one Media Attachment as cover.`)
  }

  const recipeIds = new Set<StableId>()
  const versionsByFamily = new Map<StableId, Set<number>>()
  for (const recipe of recipes) {
    if (recipeIds.has(recipe.id)) issues.push(`Edit Recipe ${recipe.id} is repeated.`)
    recipeIds.add(recipe.id)
    if (recipe.itemId !== item.id) {
      issues.push(`Edit Recipe ${recipe.id} points to a different Item.`)
    }
    const source = assetsById.get(recipe.sourceAssetId)
    if (!source) {
      issues.push(`Edit Recipe ${recipe.id} points to an Audio Asset outside the Item.`)
    }
    if (!Number.isSafeInteger(recipe.version) || recipe.version < 1) {
      issues.push(`Edit Recipe ${recipe.id} has an invalid version.`)
    }
    if (!recipe.name.trim()) issues.push(`Edit Recipe ${recipe.id} needs a name.`)
    const familyVersions = versionsByFamily.get(recipe.familyId) ?? new Set<number>()
    if (familyVersions.has(recipe.version)) {
      issues.push(`Edit Recipe family ${recipe.familyId} repeats version ${recipe.version}.`)
    }
    familyVersions.add(recipe.version)
    versionsByFamily.set(recipe.familyId, familyVersions)
    if (recipe.version === 1) {
      if (recipe.familyId !== recipe.id || recipe.previousVersionId) {
        issues.push(`Initial Edit Recipe ${recipe.id} must begin its own version family.`)
      }
    } else {
      const previous = recipe.previousVersionId
        ? recipesById.get(recipe.previousVersionId)
        : undefined
      if (
        !previous ||
        previous.familyId !== recipe.familyId ||
        previous.sourceAssetId !== recipe.sourceAssetId ||
        previous.version !== recipe.version - 1
      ) {
        issues.push(`Edit Recipe ${recipe.id} does not follow the prior family version.`)
      }
    }
    issues.push(...editOperationIssues(recipe, source))
  }

  for (const event of item.captureEvents) {
    if (event.itemId !== item.id) {
      issues.push(`Capture Event ${event.id} points to a different Item.`)
    }
    if (!item.audioAssets.some((asset) => asset.id === event.assetId)) {
      issues.push(`Capture Event ${event.id} points to an Audio Asset outside the Item.`)
    }
    if (event.locationId) {
      const location = item.locations.find((candidate) => candidate.id === event.locationId)
      if (!location || location.role !== 'capture') {
        issues.push(`Capture Event ${event.id} must reference a capture Location.`)
      }
    }
    if (event.recordistIdentityIds.length === 0) {
      issues.push(`Capture Event ${event.id} needs at least one recordist identity.`)
    }
  }

  const listeningRecordsById = new Map(item.listeningRecords.map((record) => [record.id, record]))
  const revisionChildren = new Map<StableId, number>()
  for (const record of item.listeningRecords) {
    if (!record.revisesRecordId) continue
    revisionChildren.set(
      record.revisesRecordId,
      (revisionChildren.get(record.revisesRecordId) ?? 0) + 1,
    )
  }
  for (const record of item.listeningRecords) {
    if (record.itemId !== item.id) {
      issues.push(`Listening Record ${record.id} points to a different Item.`)
    }
    if (record.body.trim().length === 0) {
      issues.push(`Listening Record ${record.id} needs a note.`)
    }
    if (record.actorKind === 'agent' || record.actorKind === 'hybrid') {
      if (!record.agentProvenance) {
        issues.push(`Listening Record ${record.id} requires agent provenance.`)
      }
    }
    if (record.authorship === 'human' && record.actorKind === 'agent') {
      issues.push(
        `Listening Record ${record.id} cannot mark a solely agent account as human-authored.`,
      )
    }
    if (listeningRecordAuthorship(record) === 'machine') {
      const claimsHearing =
        record.epistemicSummary?.includes('heard') ||
        record.statements.some((statement) => statement.category === 'heard') ||
        record.annotations.some((annotation) => annotation.epistemicStatus === 'heard')
      if (claimsHearing) {
        issues.push(
          `Machine-authored Listening Record ${record.id} cannot claim that it heard an event.`,
        )
      }
    }
    if (record.revisesRecordId) {
      const previous = listeningRecordsById.get(record.revisesRecordId)
      if (
        !previous ||
        previous.id === record.id ||
        previous.authorIdentityId !== record.authorIdentityId ||
        previous.actorKind !== record.actorKind ||
        listeningRecordAuthorship(previous) !== 'human' ||
        listeningRecordAuthorship(record) !== 'human' ||
        previous.revision + 1 !== record.revision
      ) {
        issues.push(`Listening Record ${record.id} does not follow a valid human revision.`)
      }
    } else if (record.authorship && record.revision !== 1) {
      issues.push(`Initial Listening Record ${record.id} must begin at revision 1.`)
    }
    if ((revisionChildren.get(record.id) ?? 0) > 1) {
      issues.push(`Listening Record ${record.id} has more than one direct revision.`)
    }
    if (
      (record.target.type === 'asset' || record.target.type === 'fragment') &&
      !record.target.assetId
    ) {
      issues.push(`Listening Record ${record.id} requires a target Audio Asset.`)
    }
    if (
      record.target.assetId &&
      !item.audioAssets.some((asset) => asset.id === record.target.assetId)
    ) {
      issues.push(`Listening Record ${record.id} targets an Audio Asset outside the Item.`)
    }
    if (record.target.startMs !== undefined && record.target.startMs < 0) {
      issues.push(`Listening Record ${record.id} starts before the target Audio Asset.`)
    }
    if (
      (record.target.startMs !== undefined && !Number.isInteger(record.target.startMs)) ||
      (record.target.endMs !== undefined && !Number.isInteger(record.target.endMs))
    ) {
      issues.push(`Listening Record ${record.id} timecodes must be whole milliseconds.`)
    }
    if (
      record.target.endMs !== undefined &&
      record.target.startMs !== undefined &&
      record.target.endMs < record.target.startMs
    ) {
      issues.push(`Listening Record ${record.id} ends before it starts.`)
    }
    if (record.locationId) {
      const location = item.locations.find((candidate) => candidate.id === record.locationId)
      if (!location || location.role !== 'listening') {
        issues.push(`Listening Record ${record.id} must reference a listening Location.`)
      }
    }
    for (const annotation of record.annotations) {
      if (annotation.listeningRecordId !== record.id) {
        issues.push(`Annotation ${annotation.id} points to a different Listening Record.`)
      }
      if (annotation.body.trim().length === 0) {
        issues.push(`Annotation ${annotation.id} needs a note.`)
      }
      if (annotation.startMs < 0) {
        issues.push(`Annotation ${annotation.id} starts before the target Audio Asset.`)
      }
      if (
        !Number.isInteger(annotation.startMs) ||
        (annotation.endMs !== undefined && !Number.isInteger(annotation.endMs))
      ) {
        issues.push(`Annotation ${annotation.id} timecodes must be whole milliseconds.`)
      }
      if (annotation.endMs !== undefined && annotation.endMs < annotation.startMs) {
        issues.push(`Annotation ${annotation.id} ends before it starts.`)
      }
      const targetAsset = item.audioAssets.find((asset) => asset.id === annotation.targetAssetId)
      if (!targetAsset) {
        issues.push(`Annotation ${annotation.id} targets an Audio Asset outside the Item.`)
      } else if (
        targetAsset.durationMs !== undefined &&
        (annotation.startMs > targetAsset.durationMs ||
          (annotation.endMs !== undefined && annotation.endMs > targetAsset.durationMs))
      ) {
        issues.push(`Annotation ${annotation.id} extends beyond the target Audio Asset.`)
      }
    }
  }

  return issues
}

function editOperationIssues(recipe: EditRecipe, source?: AudioAsset): string[] {
  const issues: string[] = []
  const operationTypes = new Set<EditOperation['type']>()
  let editedDuration = source?.durationMs
  let normalizationCount = 0
  for (const [operationIndex, operation] of recipe.operations.entries()) {
    if (operationTypes.has(operation.type)) {
      issues.push(`Edit Recipe ${recipe.id} repeats ${operation.type}.`)
    }
    operationTypes.add(operation.type)
    switch (operation.type) {
      case 'trim':
        if (
          !Number.isFinite(operation.startMs) ||
          !Number.isFinite(operation.endMs) ||
          operation.startMs < 0 ||
          operation.endMs <= operation.startMs ||
          (source?.durationMs !== undefined && operation.endMs > source.durationMs)
        ) {
          issues.push(`Edit Recipe ${recipe.id} has an invalid trim region.`)
        } else {
          editedDuration = operation.endMs - operation.startMs
        }
        break
      case 'fade_in':
      case 'fade_out':
        if (
          !Number.isFinite(operation.durationMs) ||
          operation.durationMs < 0 ||
          (editedDuration !== undefined && operation.durationMs > editedDuration)
        ) {
          issues.push(`Edit Recipe ${recipe.id} has an invalid ${operation.type} duration.`)
        }
        break
      case 'eq': {
        const validFreq = (hz: number) => Number.isFinite(hz) && hz >= 20 && hz <= 20_000
        if (
          !validFreq(operation.highpass.frequencyHz) ||
          !validFreq(operation.lowpass.frequencyHz)
        ) {
          issues.push(
            `Edit Recipe ${recipe.id} EQ filter frequencies must be between 20 and 20000 Hz.`,
          )
        }
        if (operation.bands.length > EQ_MAX_PEAKING_BANDS) {
          issues.push(
            `Edit Recipe ${recipe.id} EQ supports at most ${EQ_MAX_PEAKING_BANDS} peaking bands.`,
          )
        }
        for (const band of operation.bands) {
          if (
            !validFreq(band.frequencyHz) ||
            !Number.isFinite(band.gainDb) ||
            band.gainDb < -18 ||
            band.gainDb > 18 ||
            !Number.isFinite(band.q) ||
            band.q < 0.2 ||
            band.q > 12
          ) {
            issues.push(
              `Edit Recipe ${recipe.id} EQ band parameters must stay within safe bounds (20-20000 Hz, -18 to 18 dB, Q 0.2-12).`,
            )
            break
          }
        }
        break
      }
      case 'gain':
        if (!Number.isFinite(operation.db) || operation.db < -60 || operation.db > 24) {
          issues.push(`Edit Recipe ${recipe.id} gain must be between -60 and 24 dB.`)
        }
        break
      case 'channel_select': {
        const uniqueChannels = new Set(operation.channels)
        if (
          operation.channels.length === 0 ||
          uniqueChannels.size !== operation.channels.length ||
          operation.channels.some(
            (channel) =>
              !Number.isSafeInteger(channel) ||
              channel < 1 ||
              (source?.channels !== undefined && channel > source.channels),
          )
        ) {
          issues.push(`Edit Recipe ${recipe.id} has an invalid channel selection.`)
        }
        break
      }
      case 'mono_downmix':
        break
      case 'peak_normalize':
        normalizationCount += 1
        if (operationIndex !== recipe.operations.length - 1) {
          issues.push(`Edit Recipe ${recipe.id} normalization must be the final operation.`)
        }
        if (
          !Number.isFinite(operation.targetDbfs) ||
          operation.targetDbfs > 0 ||
          operation.targetDbfs < -30
        ) {
          issues.push(`Edit Recipe ${recipe.id} peak target must be between -30 and 0 dBFS.`)
        }
        break
      case 'loudness_normalize':
        normalizationCount += 1
        if (operationIndex !== recipe.operations.length - 1) {
          issues.push(`Edit Recipe ${recipe.id} normalization must be the final operation.`)
        }
        if (
          !Number.isFinite(operation.integratedLufs) ||
          operation.integratedLufs < -36 ||
          operation.integratedLufs > -5 ||
          !Number.isFinite(operation.truePeakDbtp) ||
          operation.truePeakDbtp < -9 ||
          operation.truePeakDbtp > 0
        ) {
          issues.push(`Edit Recipe ${recipe.id} has invalid loudness targets.`)
        }
        break
    }
  }
  if (normalizationCount > 1) {
    issues.push(`Edit Recipe ${recipe.id} must choose one normalization method.`)
  }
  return issues
}

export function assertValidItem(item: Item): Item {
  const issues = collectItemIssues(item)
  if (issues.length > 0) {
    throw new DomainInvariantError('The Item violates Cesta domain invariants.', issues)
  }
  return item
}

// An absent or unsupported audience must never broaden access on creation.
export function captureDefaults(
  project?: Project,
  activity?: Activity,
  template?: ProjectTemplate,
) {
  const selected = activity?.projectId === project?.id ? activity : undefined
  const visibility =
    project?.defaultVisibility === 'project' &&
    (!selected || selected.defaultVisibility === 'project')
      ? ('project' as const)
      : ('private' as const)
  const projectPolicy =
    template && template.projectId === project?.id
      ? template.defaultLocationPrivacy
      : (project?.defaultLocationPrivacy ?? 'hidden')
  const publicLocationPolicy =
    visibility === 'private'
      ? ('hidden' as const)
      : narrowerLocationPolicy(projectPolicy, selected?.defaultRights?.publicLocationPolicy)
  return { visibility, publicLocationPolicy }
}

function narrowerLocationPolicy(
  current: RightsRecord['publicLocationPolicy'],
  incoming?: RightsRecord['publicLocationPolicy'],
) {
  const order = ['exact', 'blurred', 'area_only', 'hidden']
  return incoming && order.indexOf(incoming) > order.indexOf(current) ? incoming : current
}

/** A stored public flag alone is insufficient. Hosted reads additionally require a current review. */
export function isPubliclyEligible(item: Item, template?: ProjectTemplate): boolean {
  return Boolean(
    !item.deletedAt &&
    item.status === 'published' &&
    item.visibility === 'public' &&
    item.rights?.publicationAllowed &&
    item.rights.sensitivity !== 'confidential' &&
    (template
      ? template.projectId === item.projectId &&
        collectItemReadinessIssues(item, template, 'publication').length === 0
      : ['granted', 'not_required'].includes(item.rights.consentStatus)),
  )
}

/** Legacy captures sometimes copied the Listening body into the broader Item summary. */
export function transferSummary(item: Item): string {
  return item.listeningRecords.some(
    (record) =>
      record.body.trim() &&
      item.summary.includes(record.body.trim()) &&
      (record.visibility !== 'public' || !isListeningRecordHead(item, record.id)),
  )
    ? ''
    : item.summary
}

export function createItemDraft(input: CreateItemInput, now = new Date()): Item {
  const timestamp = now.toISOString()
  return {
    id: createStableId(now.getTime()),
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    ...(input.activityId ? { activityId: input.activityId } : {}),
    ownerUserId: input.ownerUserId,
    createdByUserId: input.createdByUserId,
    title: input.title,
    summary: input.summary ?? '',
    status: 'draft',
    visibility: input.visibility,
    language: input.language,
    tags: [],
    customFields: {},
    provenance: {
      '/title': {
        source: 'user',
        actorId: input.createdByActorId ?? input.createdByUserId,
        updatedAt: timestamp,
      },
    },
    contributors: [],
    audioAssets: [],
    captureEvents: [],
    listeningRecords: [],
    locations: [],
    rights: input.rights,
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: 1,
  }
}

export interface CreateEditRecipeInput {
  sourceAssetId: StableId
  name: string
  operations: EditOperation[]
  output: EditRecipeOutput
  createdByUserId: StableId
}

export function createEditRecipe(
  item: Item,
  input: CreateEditRecipeInput,
  now = new Date(),
): EditRecipe {
  const id = createStableId(now.getTime())
  const recipe: EditRecipe = {
    id,
    familyId: id,
    itemId: item.id,
    sourceAssetId: input.sourceAssetId,
    version: 1,
    name: input.name.trim(),
    operations: structuredClone(input.operations),
    output: structuredClone(input.output),
    createdByUserId: input.createdByUserId,
    createdAt: now.toISOString(),
  }
  assertValidItem({ ...item, editRecipes: [...(item.editRecipes ?? []), recipe] })
  return recipe
}

export function createEditRecipeVersion(
  item: Item,
  previousVersionId: StableId,
  changes: Pick<CreateEditRecipeInput, 'name' | 'operations' | 'output' | 'createdByUserId'>,
  now = new Date(),
): EditRecipe {
  const previous = item.editRecipes?.find((recipe) => recipe.id === previousVersionId)
  if (!previous) {
    throw new DomainInvariantError('Cannot version a missing Edit Recipe.', [
      `Edit Recipe ${previousVersionId} is not part of Item ${item.id}.`,
    ])
  }
  const recipe: EditRecipe = {
    id: createStableId(now.getTime()),
    familyId: previous.familyId,
    itemId: item.id,
    sourceAssetId: previous.sourceAssetId,
    previousVersionId: previous.id,
    version: previous.version + 1,
    name: changes.name.trim(),
    operations: structuredClone(changes.operations),
    output: structuredClone(changes.output),
    createdByUserId: changes.createdByUserId,
    createdAt: now.toISOString(),
  }
  assertValidItem({ ...item, editRecipes: [...(item.editRecipes ?? []), recipe] })
  return recipe
}

export function addEditRecipe(item: Item, recipe: EditRecipe, now = new Date()): Item {
  if (item.editRecipes?.some((candidate) => candidate.id === recipe.id)) return item
  return assertValidItem(
    revise(item, { editRecipes: [...(item.editRecipes ?? []), structuredClone(recipe)] }, now),
  )
}

function revise(item: Item, changes: Partial<Item>, now = new Date()): Item {
  const next = {
    ...item,
    ...changes,
    updatedAt: now.toISOString(),
    revision: item.revision + 1,
  }
  return {
    ...next,
    derivedKind: deriveItemKind(next),
  }
}

function pointerSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

function pointerValue(value: string): string {
  return value.replaceAll('~1', '/').replaceAll('~0', '~')
}

function userProvenance(
  actorId: StableId,
  sourceField: string,
  updatedAt: string,
): ProvenanceEntry {
  return {
    source: 'user',
    sourceField,
    actorId,
    acceptedByUser: true,
    updatedAt,
  }
}

function markChangedFields(
  item: Item,
  changes: Parameters<typeof updateItem>[1],
  actorId: StableId,
  updatedAt: string,
): Record<string, ProvenanceEntry> {
  const provenance = { ...item.provenance }
  for (const key of Object.keys(changes) as Array<keyof typeof changes>) {
    if (key === 'rights') {
      for (const rightKey of Object.keys(changes.rights ?? {}) as (keyof RightsRecord)[]) {
        // The editor submits the full rights record. Editing the licence or
        // notes is not individual approval of an unchanged imported grant.
        if (changes.rights?.[rightKey] === item.rights[rightKey]) continue
        provenance[`/rights/${pointerSegment(rightKey)}`] = userProvenance(
          actorId,
          'metadata_editor',
          updatedAt,
        )
      }
      continue
    }
    if (key === 'customFields') {
      for (const customKey of Object.keys(changes.customFields ?? {})) {
        provenance[`/customFields/${pointerSegment(customKey)}`] = userProvenance(
          actorId,
          'metadata_editor',
          updatedAt,
        )
      }
      continue
    }
    if (key === 'tags') {
      const nextTags = new Set(changes.tags ?? [])
      for (const path of Object.keys(provenance)) {
        if (path.startsWith('/tags/') && !nextTags.has(pointerValue(path.slice('/tags/'.length)))) {
          delete provenance[path]
        }
      }
      for (const tag of nextTags) {
        provenance[`/tags/${pointerSegment(tag)}`] = userProvenance(
          actorId,
          'metadata_editor',
          updatedAt,
        )
      }
      continue
    }
    provenance[`/${String(key)}`] = userProvenance(actorId, 'metadata_editor', updatedAt)
  }
  return provenance
}

function inheritedProvenance(activity: Activity, updatedAt: string): ProvenanceEntry {
  return {
    source: 'inherited',
    sourceField: 'activity',
    inheritedFromId: activity.id,
    updatedAt,
  }
}

function canReplaceInherited(provenance: Record<string, ProvenanceEntry>, path: string): boolean {
  const entry = provenance[path]
  return !entry || entry.source === 'inherited'
}

export function applyActivityInheritance(
  item: Item,
  activity: Activity,
  expectedRevision: number,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  if (activity.projectId !== item.projectId) {
    throw new DomainInvariantError('Cannot inherit an Activity from a different Project.', [
      `Activity ${activity.id} belongs to ${activity.projectId}; expected ${item.projectId}.`,
    ])
  }

  const updatedAt = now.toISOString()
  const provenance = { ...item.provenance }
  const inheritedPaths = Object.entries(provenance)
    .filter(([, entry]) => entry.source === 'inherited' && entry.sourceField === 'activity')
    .map(([path]) => path)

  const tags = item.tags.filter((tag) => {
    const entry = provenance[`/tags/${pointerSegment(tag)}`]
    return !(entry?.source === 'inherited' && entry.sourceField === 'activity')
  })
  const customFields = { ...item.customFields }
  const rights: RightsRecord = { ...item.rights }
  const incomingRights = activity.defaultRights ?? {}
  for (const path of inheritedPaths) {
    if (path.startsWith('/customFields/')) {
      const field = pointerValue(path.slice('/customFields/'.length))
      delete customFields[field]
      delete provenance[path]
    }
    if (path.startsWith('/tags/')) {
      delete provenance[path]
    }
    if (path.startsWith('/rights/')) {
      // Rights inherited from the previous Activity that the new one does not
      // set would otherwise survive with provenance pointing at the old
      // Activity. Drop the stale provenance so they read as plain item rights.
      const key = pointerValue(path.slice('/rights/'.length))
      if (!(key in incomingRights)) delete provenance[path]
    }
  }

  provenance['/activityId'] = inheritedProvenance(activity, updatedAt)
  for (const tag of activity.defaultTags.map((value) => value.trim()).filter(Boolean)) {
    if (tags.includes(tag)) continue
    tags.push(tag)
    provenance[`/tags/${pointerSegment(tag)}`] = inheritedProvenance(activity, updatedAt)
  }

  const inheritedCustomFields: Record<string, unknown> = {
    'cesta:activityTitle': structuredClone(activity.title),
    ...(activity.placeLabel ? { 'cesta:activityPlace': activity.placeLabel } : {}),
    ...(activity.municipality ? { 'cesta:municipality': activity.municipality } : {}),
    ...(activity.startsAt ? { 'cesta:activityStartsAt': activity.startsAt } : {}),
    ...(activity.endsAt ? { 'cesta:activityEndsAt': activity.endsAt } : {}),
    ...(activity.instructions
      ? { 'cesta:activityInstructions': structuredClone(activity.instructions) }
      : {}),
  }
  for (const [key, value] of Object.entries(inheritedCustomFields)) {
    const path = `/customFields/${pointerSegment(key)}`
    if (!canReplaceInherited(provenance, path)) continue
    customFields[key] = value
    provenance[path] = inheritedProvenance(activity, updatedAt)
  }

  let visibility = item.visibility
  if (
    canReplaceInherited(provenance, '/visibility') &&
    (activity.defaultVisibility === visibility ||
      activity.defaultVisibility === 'private' ||
      (activity.defaultVisibility === 'project' && ['public', 'link'].includes(visibility)))
  ) {
    visibility = activity.defaultVisibility
    provenance['/visibility'] = inheritedProvenance(activity, updatedAt)
  }

  for (const [key, value] of Object.entries(incomingRights)) {
    if (value === undefined) continue
    const path = `/rights/${pointerSegment(key)}`
    if (!canReplaceInherited(provenance, path)) continue
    // Defaults may restrict an Item. They cannot supply consent or grant new permissions.
    if ((key === 'publicationAllowed' || key === 'machineProcessingAllowed') && value === true)
      continue
    if (
      key === 'consentStatus' &&
      (['granted', 'not_required'].includes(String(value)) ||
        rights.consentStatus === 'withdrawn' ||
        (rights.consentStatus === 'restricted' && value !== 'withdrawn'))
    )
      continue
    if (key === 'sensitivity' && rights.sensitivity !== 'normal' && value !== 'confidential')
      continue
    if (
      key === 'publicLocationPolicy' &&
      narrowerLocationPolicy(rights.publicLocationPolicy, incomingRights.publicLocationPolicy) !==
        value
    )
      continue
    if (key === 'downloadPolicy' && rights.downloadPolicy) continue
    ;(rights as unknown as Record<string, unknown>)[key] = value
    provenance[path] = inheritedProvenance(activity, updatedAt)
  }

  return assertValidItem(
    revise(
      item,
      {
        activityId: activity.id,
        tags,
        customFields,
        visibility,
        rights,
        provenance,
      },
      now,
    ),
  )
}

export function updateItem(
  item: Item,
  changes: Partial<
    Pick<
      Item,
      | 'title'
      | 'summary'
      | 'projectId'
      | 'activityId'
      | 'ownerUserId'
      | 'visibility'
      | 'language'
      | 'tags'
      | 'recordingCategory'
      | 'acousticEnvironment'
      | 'participants'
      | 'institutionalCode'
      | 'customFields'
      | 'rights'
      | 'locations'
      | 'contributors'
      | 'attachments'
    >
  >,
  expectedRevision: number,
  now: Date,
  /** The actor making the change: an actor id, never a user id. */
  actorId: StableId,
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const normalized = changes.tags
    ? { ...changes, tags: [...new Set(changes.tags.map((tag) => tag.trim()).filter(Boolean))] }
    : changes
  const provenance = markChangedFields(item, normalized, actorId, now.toISOString())
  return assertValidItem(revise(item, { ...normalized, provenance }, now))
}

export function applyBulkMetadata(
  item: Item,
  changes: BulkMetadataChanges,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  let next = changes.activity
    ? applyActivityInheritance(item, changes.activity, item.revision, now)
    : item
  const patch: Parameters<typeof updateItem>[1] = {}
  const provenance = { ...next.provenance }
  const updatedAt = now.toISOString()
  if (changes.addTags || changes.removeTags) {
    const removed = new Set((changes.removeTags ?? []).map((tag) => tag.trim()).filter(Boolean))
    for (const tag of removed) delete provenance[`/tags/${pointerSegment(tag)}`]
    const added = (changes.addTags ?? []).map((tag) => tag.trim()).filter(Boolean)
    patch.tags = [
      ...new Set(
        [...next.tags, ...added].map((tag) => tag.trim()).filter((tag) => tag && !removed.has(tag)),
      ),
    ]
    for (const tag of added) {
      provenance[`/tags/${pointerSegment(tag)}`] = userProvenance(
        actorId,
        'bulk_metadata_editor',
        updatedAt,
      )
    }
  }
  if (changes.visibility) {
    patch.visibility = changes.visibility
    provenance['/visibility'] = userProvenance(actorId, 'bulk_metadata_editor', updatedAt)
  }
  if (changes.rights) {
    patch.rights = { ...next.rights, ...changes.rights }
    for (const key of Object.keys(changes.rights)) {
      provenance[`/rights/${pointerSegment(key)}`] = userProvenance(
        actorId,
        'bulk_metadata_editor',
        updatedAt,
      )
    }
  }
  if (changes.customFields) {
    patch.customFields = { ...next.customFields, ...changes.customFields }
    for (const key of Object.keys(changes.customFields)) {
      provenance[`/customFields/${pointerSegment(key)}`] = userProvenance(
        actorId,
        'bulk_metadata_editor',
        updatedAt,
      )
    }
  }
  if (Object.keys(patch).length === 0) return next
  next = assertValidItem(
    revise({ ...next, revision: item.revision }, { ...patch, provenance }, now),
  )
  return next
}

export function updateLocationGeometry(
  item: Item,
  locationId: StableId,
  scope: SpatialGeometryScope,
  geometry: GeoJsonGeometry | undefined,
  expectedRevision: number,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const location = item.locations.find((candidate) => candidate.id === locationId)
  if (!location) {
    throw new DomainInvariantError('Cannot update a missing Location.', [
      `Location ${locationId} is not part of Item ${item.id}.`,
    ])
  }
  const timestamp = now.toISOString()
  const locations = item.locations.map((candidate) => {
    if (candidate.id !== locationId) return candidate
    if (scope === 'public') {
      return {
        ...candidate,
        ...(geometry
          ? { publicGeometry: structuredClone(geometry) }
          : { publicGeometry: undefined }),
        updatedAt: timestamp,
      }
    }
    return {
      ...candidate,
      ...(geometry
        ? { geometry: structuredClone(geometry), bbox: geometryBbox(geometry) }
        : { geometry: undefined, bbox: undefined }),
      updatedAt: timestamp,
    }
  })
  return assertValidItem(revise(item, { locations }, now))
}

export function transitionItem(
  item: Item,
  status: ItemStatus,
  expectedRevision: number,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  return assertValidItem(revise(item, { status }, now))
}

export function transitionItemWithTemplate(
  item: Item,
  status: ItemStatus,
  template: ProjectTemplate,
  expectedRevision: number,
  now = new Date(),
): Item {
  if (status === 'submitted') assertItemReady(item, template, 'submission')
  if (status === 'published') assertItemReady(item, template, 'publication')
  return transitionItem(item, status, expectedRevision, now)
}

export function attachAudioAsset(item: Item, asset: AudioAsset, now = new Date()): Item {
  if (asset.itemId !== item.id) {
    throw new DomainInvariantError('Cannot attach an Audio Asset to a different Item.', [
      `Asset ${asset.id} targets ${asset.itemId}; expected ${item.id}.`,
    ])
  }
  if (item.audioAssets.some((existing) => existing.id === asset.id)) return item
  return assertValidItem(revise(item, { audioAssets: [...item.audioAssets, asset] }, now))
}

export function addMediaAttachment(
  item: Item,
  attachment: MediaAttachment,
  now = new Date(),
): Item {
  if (attachment.itemId !== item.id) {
    throw new DomainInvariantError('Cannot attach a Media Attachment to a different Item.', [
      `Media Attachment ${attachment.id} targets ${attachment.itemId}; expected ${item.id}.`,
    ])
  }
  const existing = item.attachments ?? []
  if (existing.some((candidate) => candidate.id === attachment.id)) return item
  const normalized = attachment.isCover
    ? [
        ...existing.map((candidate) =>
          candidate.isCover ? { ...candidate, isCover: false } : candidate,
        ),
        attachment,
      ]
    : [...existing, attachment]
  const ordered = normalized.map((entry, index) => ({ ...entry, order: index }))
  return assertValidItem(revise(item, { attachments: ordered }, now))
}

export function updateMediaAttachment(
  item: Item,
  attachmentId: StableId,
  changes: Partial<
    Pick<MediaAttachment, 'kind' | 'caption' | 'altText' | 'isCover' | 'visibility'>
  >,
  expectedRevision: number,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const existing = item.attachments ?? []
  if (!existing.some((candidate) => candidate.id === attachmentId)) {
    throw new DomainInvariantError('Cannot update a missing Media Attachment.', [
      `Media Attachment ${attachmentId} is not part of Item ${item.id}.`,
    ])
  }
  const next = existing.map((candidate) => {
    if (candidate.id === attachmentId) {
      return { ...candidate, ...changes }
    }
    if (changes.isCover === true && candidate.isCover) {
      return { ...candidate, isCover: false }
    }
    return candidate
  })
  return assertValidItem(revise(item, { attachments: next }, now))
}

export function removeMediaAttachment(
  item: Item,
  attachmentId: StableId,
  expectedRevision?: number,
  now = new Date(),
): Item {
  if (expectedRevision !== undefined && expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const remaining = (item.attachments ?? [])
    .filter((candidate) => candidate.id !== attachmentId)
    .map((candidate, index) => ({ ...candidate, order: index }))
  return assertValidItem(
    revise(item, { attachments: remaining.length > 0 ? remaining : undefined }, now),
  )
}

export function reorderMediaAttachments(
  item: Item,
  orderedIds: StableId[],
  expectedRevision: number,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const existing = item.attachments ?? []
  const byId = new Map(existing.map((candidate) => [candidate.id, candidate]))
  if (
    orderedIds.length !== existing.length ||
    new Set(orderedIds).size !== existing.length ||
    orderedIds.some((id) => !byId.has(id))
  ) {
    throw new DomainInvariantError('Cannot reorder Media Attachments with mismatched IDs.', [
      `Expected ${existing.length} attachment IDs matching Item ${item.id}.`,
    ])
  }
  const reordered = orderedIds.map((id, index) => ({ ...byId.get(id)!, order: index }))
  return assertValidItem(revise(item, { attachments: reordered }, now))
}

export function addCaptureEvent(item: Item, event: CaptureEvent, now = new Date()): Item {
  if (event.itemId !== item.id) {
    throw new DomainInvariantError('Cannot add a Capture Event to a different Item.', [
      `Capture Event ${event.id} targets ${event.itemId}; expected ${item.id}.`,
    ])
  }
  if (item.captureEvents.some((existing) => existing.id === event.id)) return item
  return assertValidItem(revise(item, { captureEvents: [...item.captureEvents, event] }, now))
}

export function updateCaptureEvent(
  item: Item,
  eventId: StableId,
  changes: Partial<
    Pick<
      CaptureEvent,
      | 'startedAt'
      | 'locationId'
      | 'recordistIdentityIds'
      | 'equipment'
      | 'fieldContext'
      | 'customFields'
    >
  >,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const index = item.captureEvents.findIndex((event) => event.id === eventId)
  if (index === -1) {
    throw new DomainInvariantError('Cannot update a missing Capture Event.', [
      `Capture Event ${eventId} is not part of Item ${item.id}.`,
    ])
  }

  const timestamp = now.toISOString()
  const current = item.captureEvents[index]!
  const event: CaptureEvent = {
    ...current,
    ...changes,
    updatedAt: timestamp,
    revision: current.revision + 1,
  }
  const captureEvents = item.captureEvents.map((candidate, candidateIndex) =>
    candidateIndex === index ? event : candidate,
  )
  const provenance = { ...item.provenance }
  for (const field of Object.keys(changes)) {
    provenance[`/capture_events/${eventId}/${field}`] = {
      source: 'user',
      sourceField: 'metadata_review',
      actorId,
      acceptedByUser: true,
      updatedAt: timestamp,
    }
  }
  return assertValidItem(revise(item, { captureEvents, provenance }, now))
}

export function removeAudioAsset(
  item: Item,
  assetId: StableId,
  expectedRevision?: number,
  now = new Date(),
): Item {
  if (expectedRevision !== undefined && expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const referencedBy = item.listeningRecords.find(
    (record) =>
      record.target.assetId === assetId ||
      record.annotations.some((annotation) => annotation.targetAssetId === assetId),
  )
  if (referencedBy) {
    throw new DomainInvariantError('Cannot remove an Audio Asset used by a Listening Record.', [
      `Audio Asset ${assetId} is part of immutable Listening Record ${referencedBy.id}.`,
    ])
  }
  const referencedByRecipe = item.editRecipes?.find((recipe) => recipe.sourceAssetId === assetId)
  if (referencedByRecipe) {
    throw new DomainInvariantError('Cannot remove an Audio Asset used by an Edit Recipe.', [
      `Audio Asset ${assetId} is the source for Edit Recipe ${referencedByRecipe.id}.`,
    ])
  }
  const referencedByDerivative = item.audioAssets.find(
    (asset) => asset.id !== assetId && asset.sourceAssetId === assetId,
  )
  if (referencedByDerivative) {
    throw new DomainInvariantError('Cannot remove an Audio Asset used by a derived Asset.', [
      `Audio Asset ${assetId} is the source for Audio Asset ${referencedByDerivative.id}.`,
    ])
  }
  return assertValidItem(
    revise(
      item,
      {
        audioAssets: item.audioAssets.filter((asset) => asset.id !== assetId),
        captureEvents: item.captureEvents.filter((event) => event.assetId !== assetId),
      },
      now,
    ),
  )
}

export function addListeningRecord(item: Item, record: ListeningRecord, now = new Date()): Item {
  if (record.itemId !== item.id) {
    throw new DomainInvariantError('Cannot add a Listening Record to a different Item.', [
      `Record ${record.id} targets ${record.itemId}; expected ${item.id}.`,
    ])
  }
  if (item.listeningRecords.some((existing) => existing.id === record.id)) return item
  // A machine account is the agent's, never the person responsible for running it. Checked on
  // new records only: stored accounts are left as they are (they are never rewritten in bulk).
  if (
    listeningRecordAuthorship(record) === 'machine' &&
    record.agentProvenance?.responsibleUserId !== undefined &&
    record.authorIdentityId === record.agentProvenance.responsibleUserId
  ) {
    throw new DomainInvariantError('A machine Listening Record needs its own actor.', [
      `Record ${record.id} is attributed to its responsible user ${record.authorIdentityId}.`,
    ])
  }
  return assertValidItem(
    revise(item, { listeningRecords: [...item.listeningRecords, record] }, now),
  )
}

export function listeningRecordAuthorship(record: ListeningRecord): 'human' | 'machine' {
  if (record.authorship) return record.authorship
  return record.actorKind === 'human' || record.actorKind === 'collective' ? 'human' : 'machine'
}

export function isListeningRecordHead(item: Item, recordId: StableId): boolean {
  return !item.listeningRecords.some((record) => record.revisesRecordId === recordId)
}

export function canReviseListeningRecord(
  item: Item,
  record: ListeningRecord,
  actorId: StableId,
): boolean {
  return (
    listeningRecordAuthorship(record) === 'human' &&
    record.authorIdentityId === actorId &&
    isListeningRecordHead(item, record.id)
  )
}

type ListeningRecordRevisionChanges = Partial<
  Pick<
    ListeningRecord,
    | 'target'
    | 'title'
    | 'body'
    | 'language'
    | 'listenedAt'
    | 'locationId'
    | 'method'
    | 'context'
    | 'visibility'
    | 'epistemicSummary'
    | 'statements'
    | 'annotations'
    | 'customFields'
  >
>

/**
 * Backward-compatible name for additive human revision. This function never
 * rewrites an existing Listening Record in place.
 */
export function updateListeningRecord(
  item: Item,
  recordId: StableId,
  changes: ListeningRecordRevisionChanges,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  return reviseListeningRecord(item, recordId, changes, expectedRevision, actorId, now)
}

/**
 * Save an edit to a locally owned human account as a new immutable version.
 * The prior account remains addressable and machine accounts are never
 * rewritten through this path.
 */
export function reviseListeningRecord(
  item: Item,
  recordId: StableId,
  changes: ListeningRecordRevisionChanges,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const current = item.listeningRecords.find((record) => record.id === recordId)
  if (!current) {
    throw new DomainInvariantError('Cannot revise a missing Listening Record.', [
      `Listening Record ${recordId} is not part of Item ${item.id}.`,
    ])
  }
  if (listeningRecordAuthorship(current) === 'machine') {
    throw new DomainInvariantError('Machine-authored Listening Records are immutable.', [
      `Listening Record ${recordId} must be answered with a separate human record instead of edited.`,
    ])
  }
  if (!canReviseListeningRecord(item, current, actorId)) {
    throw new DomainInvariantError('Only the current locally owned human version can be revised.', [
      `Listening Record ${recordId} is machine-authored, belongs to another author, or already has a later version.`,
    ])
  }

  const timestamp = now.toISOString()
  const nextId = createStableId(now.getTime())
  const next: ListeningRecord = {
    ...current,
    ...changes,
    id: nextId,
    itemId: current.itemId,
    authorIdentityId: current.authorIdentityId,
    actorKind: current.actorKind,
    authorship: 'human',
    revisesRecordId: current.id,
    annotations: (changes.annotations ?? current.annotations).map((annotation, index) => ({
      ...annotation,
      id: createStableId(now.getTime() + index + 1),
      listeningRecordId: nextId,
      createdAt: timestamp,
      updatedAt: timestamp,
    })),
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: current.revision + 1,
  }
  return assertValidItem(revise(item, { listeningRecords: [...item.listeningRecords, next] }, now))
}

export function addListeningAnnotation(
  item: Item,
  recordId: StableId,
  annotation: Annotation,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  const record = item.listeningRecords.find((candidate) => candidate.id === recordId)
  if (!record) {
    throw new DomainInvariantError('Cannot annotate a missing Listening Record.', [
      `Listening Record ${recordId} is not part of Item ${item.id}.`,
    ])
  }
  if (record.annotations.some((candidate) => candidate.id === annotation.id)) return item
  return updateListeningRecord(
    item,
    recordId,
    { annotations: [...record.annotations, annotation] },
    expectedRevision,
    actorId,
    now,
  )
}

export function removeListeningRecord(
  item: Item,
  recordId: StableId,
  expectedRevision: number,
  actorId: StableId,
  now = new Date(),
): Item {
  if (expectedRevision !== item.revision) {
    throw new RevisionConflictError(expectedRevision, item.revision)
  }
  const record = item.listeningRecords.find((candidate) => candidate.id === recordId)
  if (!record) {
    throw new DomainInvariantError('Cannot remove a missing Listening Record.', [
      `Listening Record ${recordId} is not part of Item ${item.id}.`,
    ])
  }
  if (!canReviseListeningRecord(item, record, actorId)) {
    throw new DomainInvariantError('Only the current locally owned human version can be removed.', [
      `Listening Record ${recordId} is machine-authored, belongs to another author, or already has a later version.`,
    ])
  }
  return assertValidItem(
    revise(
      item,
      { listeningRecords: item.listeningRecords.filter((record) => record.id !== recordId) },
      now,
    ),
  )
}
