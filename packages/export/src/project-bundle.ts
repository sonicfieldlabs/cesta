import {
  CESTA_SCHEMA_VERSION,
  assertValidProjectTemplate,
  type Activity,
  type AudioAsset,
  type Item,
  type MediaAttachment,
  type Project,
  type ProjectTemplate,
  type RightsRecord,
  type StableId,
  normalizeLicense,
} from '@cesta/domain'
import { validateProjectBundle, type SchemaIssue } from '@cesta/schemas'
import {
  canonicalJson,
  createZip,
  decodeUtf8,
  readZip,
  safeFilename,
  sha256,
  utf8,
  type ZipLimits,
} from './canonical.js'
import {
  deserializeItemSidecar,
  serializeItemSidecar,
  type ItemSidecar,
  type PortableAttributionProfile,
  serializeAttributionProfiles,
} from './sidecar.js'
import { projectItemsCsv, projectLocationsGeoJson } from './tabular.js'

export const CESTA_PROJECT_BUNDLE_SCHEMA_URL =
  'https://labs.sonicfield.org/cesta/schemas/0.1.0/cesta-project-bundle.schema.json' as const

type BundleContentMode = 'complete' | 'metadata_only'
type BundleManifestKind = 'metadata' | 'asset' | 'attachment' | 'export' | 'documentation'

interface ProjectData {
  id: StableId
  workspace_id: StableId
  slug: string
  title: Project['title']
  description?: Project['description']
  status: Project['status']
  default_language: Project['defaultLanguage']
  default_visibility: Project['defaultVisibility']
  default_location_privacy: Project['defaultLocationPrivacy']
  created_by_user_id: StableId
  revision: number
  created_at: string
  updated_at: string
}

interface ActivityData {
  id: StableId
  project_id: StableId
  title: Activity['title']
  description?: Activity['description']
  starts_at?: string
  ends_at?: string
  time_zone?: string
  place_label?: string
  municipality?: string
  default_tags: string[]
  default_visibility: Activity['defaultVisibility']
  default_rights?: RightsData
  instructions?: Activity['instructions']
  route?: Activity['route']
  created_by_user_id: StableId
  revision: number
  created_at: string
  updated_at: string
}

interface RightsData {
  rights_holder?: string
  license?: string
  consent_status?: RightsRecord['consentStatus']
  sensitivity?: RightsRecord['sensitivity']
  publication_allowed?: boolean
  machine_processing_allowed?: boolean
  public_location_policy?: RightsRecord['publicLocationPolicy']
  download_policy?: RightsRecord['downloadPolicy']
  notes?: string
}

interface ProjectTemplateData {
  id: StableId
  project_id: StableId
  name: ProjectTemplate['name']
  fields: Array<{
    key: ProjectTemplate['fields'][number]['key']
    label: ProjectTemplate['fields'][number]['label']
    help_text?: ProjectTemplate['fields'][number]['helpText']
    visible: boolean
    requirement: ProjectTemplate['fields'][number]['requirement']
    editable_by: ProjectTemplate['fields'][number]['editableBy']
    default_value?: unknown
    vocabulary?: ProjectTemplate['fields'][number]['vocabulary']
  }>
  allowed_geometry_types: ProjectTemplate['allowedGeometryTypes']
  default_location_privacy: ProjectTemplate['defaultLocationPrivacy']
  publication_requires_consent: boolean
  publication_requires_rights_holder: boolean
  created_by_user_id: StableId
  revision: number
  created_at: string
  updated_at: string
}

export interface ProjectBundleManifestEntry {
  path: string
  sha256: string
  size_bytes: number
  kind: BundleManifestKind
  item_id?: StableId
  asset_id?: StableId
  asset_role?: AudioAsset['role']
  attachment_id?: StableId
}

export interface ProjectBundleDescriptor {
  $schema: typeof CESTA_PROJECT_BUNDLE_SCHEMA_URL
  schema_version: typeof CESTA_SCHEMA_VERSION
  bundle_id: StableId
  exported_at: string
  content_mode: BundleContentMode
  omitted_asset_ids: StableId[]
  /** Absent in bundles written before attachments travelled with a Project. */
  omitted_attachment_ids?: StableId[]
  project: ProjectData
  project_template: ProjectTemplateData
  activities: ActivityData[]
  items: ItemSidecar[]
  manifest: ProjectBundleManifestEntry[]
}

export interface ProjectBundleAssetInput {
  assetId: StableId
  bytes: Uint8Array
}

export interface ProjectBundleAttachmentInput {
  attachmentId: StableId
  bytes: Uint8Array
}

export interface CreateProjectBundleInput {
  bundleId: StableId
  exportedAt?: string
  contentMode: BundleContentMode
  project: Project
  projectTemplate: ProjectTemplate
  activities: Activity[]
  items: Item[]
  assets?: ProjectBundleAssetInput[]
  attachments?: ProjectBundleAttachmentInput[]
  attributionProfiles?: readonly PortableAttributionProfile[]
  /** Zip size limits; the defaults are the browser-safe ones in `createZip`. */
  limits?: ZipLimits
}

export interface CreatedProjectBundle {
  bytes: Uint8Array
  descriptor: ProjectBundleDescriptor
  files: Record<string, Uint8Array>
}

export interface ImportedProjectBundle {
  descriptor: ProjectBundleDescriptor
  project: Project
  projectTemplate: ProjectTemplate
  activities: Activity[]
  items: Item[]
  files: Record<string, Uint8Array>
  identity: ProjectBundleIdentity
}

export interface ProjectBundleIdentity {
  ids: StableId[]
  assetChecksums: Array<{ id: StableId; sha256: string }>
  attachmentChecksums: Array<{ id: StableId; sha256: string }>
}

export interface ProjectBundleImportTarget {
  /** Set false when the destination can commit metadata only. */
  acceptsAssetPayloads?: boolean
  findConflictingIds(ids: StableId[]): Promise<StableId[]>
  commit(bundle: ImportedProjectBundle): Promise<void>
}

export class ProjectBundleValidationError extends Error {
  override readonly name = 'ProjectBundleValidationError'

  constructor(readonly issues: SchemaIssue[] | string[]) {
    super(
      `Invalid Cesta project bundle: ${issues
        .map((issue) => (typeof issue === 'string' ? issue : `${issue.path} ${issue.message}`))
        .join('; ')}`,
    )
  }
}

function portableId(id: StableId): string {
  return id.replace(/^urn:uuid:/u, '')
}

function serializeRights(rights: Partial<RightsRecord>): RightsData {
  return {
    ...(rights.rightsHolder ? { rights_holder: rights.rightsHolder } : {}),
    ...(rights.license ? { license: normalizeLicense(rights.license) } : {}),
    ...(rights.consentStatus ? { consent_status: rights.consentStatus } : {}),
    ...(rights.sensitivity ? { sensitivity: rights.sensitivity } : {}),
    ...(rights.publicationAllowed !== undefined
      ? { publication_allowed: rights.publicationAllowed }
      : {}),
    ...(rights.machineProcessingAllowed !== undefined
      ? { machine_processing_allowed: rights.machineProcessingAllowed }
      : {}),
    ...(rights.publicLocationPolicy ? { public_location_policy: rights.publicLocationPolicy } : {}),
    ...(rights.downloadPolicy ? { download_policy: rights.downloadPolicy } : {}),
    ...(rights.notes ? { notes: rights.notes } : {}),
  }
}

function deserializeRights(rights: RightsData): Partial<RightsRecord> {
  return {
    ...(rights.rights_holder ? { rightsHolder: rights.rights_holder } : {}),
    ...(rights.license ? { license: normalizeLicense(rights.license) } : {}),
    ...(rights.consent_status ? { consentStatus: rights.consent_status } : {}),
    ...(rights.sensitivity ? { sensitivity: rights.sensitivity } : {}),
    ...(rights.publication_allowed !== undefined
      ? { publicationAllowed: rights.publication_allowed }
      : {}),
    ...(rights.machine_processing_allowed !== undefined
      ? { machineProcessingAllowed: rights.machine_processing_allowed }
      : {}),
    ...(rights.public_location_policy
      ? { publicLocationPolicy: rights.public_location_policy }
      : {}),
    ...(rights.download_policy ? { downloadPolicy: rights.download_policy } : {}),
    ...(rights.notes ? { notes: rights.notes } : {}),
  }
}

function serializeProject(project: Project): ProjectData {
  return {
    id: project.id,
    workspace_id: project.workspaceId,
    slug: project.slug,
    title: structuredClone(project.title),
    ...(project.description ? { description: structuredClone(project.description) } : {}),
    status: project.status,
    default_language: project.defaultLanguage,
    default_visibility: project.defaultVisibility,
    default_location_privacy: project.defaultLocationPrivacy,
    created_by_user_id: project.createdByUserId,
    revision: project.revision,
    created_at: project.createdAt,
    updated_at: project.updatedAt,
  }
}

function deserializeProject(project: ProjectData): Project {
  return {
    id: project.id,
    workspaceId: project.workspace_id,
    slug: project.slug,
    title: structuredClone(project.title),
    ...(project.description ? { description: structuredClone(project.description) } : {}),
    status: project.status,
    defaultLanguage: project.default_language,
    defaultVisibility: project.default_visibility,
    defaultLocationPrivacy: project.default_location_privacy,
    createdByUserId: project.created_by_user_id,
    revision: project.revision,
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  }
}

function serializeActivity(activity: Activity): ActivityData {
  return {
    id: activity.id,
    project_id: activity.projectId,
    title: structuredClone(activity.title),
    ...(activity.description ? { description: structuredClone(activity.description) } : {}),
    ...(activity.startsAt ? { starts_at: activity.startsAt } : {}),
    ...(activity.endsAt ? { ends_at: activity.endsAt } : {}),
    ...(activity.timeZone ? { time_zone: activity.timeZone } : {}),
    ...(activity.placeLabel ? { place_label: activity.placeLabel } : {}),
    ...(activity.municipality ? { municipality: activity.municipality } : {}),
    default_tags: [...activity.defaultTags],
    default_visibility: activity.defaultVisibility,
    ...(activity.defaultRights ? { default_rights: serializeRights(activity.defaultRights) } : {}),
    ...(activity.instructions ? { instructions: structuredClone(activity.instructions) } : {}),
    ...(activity.route ? { route: structuredClone(activity.route) } : {}),
    created_by_user_id: activity.createdByUserId,
    revision: activity.revision,
    created_at: activity.createdAt,
    updated_at: activity.updatedAt,
  }
}

function deserializeActivity(activity: ActivityData): Activity {
  return {
    id: activity.id,
    projectId: activity.project_id,
    title: structuredClone(activity.title),
    ...(activity.description ? { description: structuredClone(activity.description) } : {}),
    ...(activity.starts_at ? { startsAt: activity.starts_at } : {}),
    ...(activity.ends_at ? { endsAt: activity.ends_at } : {}),
    ...(activity.time_zone ? { timeZone: activity.time_zone } : {}),
    ...(activity.place_label ? { placeLabel: activity.place_label } : {}),
    ...(activity.municipality ? { municipality: activity.municipality } : {}),
    defaultTags: [...activity.default_tags],
    defaultVisibility: activity.default_visibility,
    ...(activity.default_rights
      ? { defaultRights: deserializeRights(activity.default_rights) }
      : {}),
    ...(activity.instructions ? { instructions: structuredClone(activity.instructions) } : {}),
    ...(activity.route ? { route: structuredClone(activity.route) } : {}),
    createdByUserId: activity.created_by_user_id,
    revision: activity.revision,
    createdAt: activity.created_at,
    updatedAt: activity.updated_at,
  }
}

function serializeProjectTemplate(template: ProjectTemplate): ProjectTemplateData {
  return {
    id: template.id,
    project_id: template.projectId,
    name: structuredClone(template.name),
    fields: template.fields.map((field) => ({
      key: field.key,
      label: structuredClone(field.label),
      ...(field.helpText ? { help_text: structuredClone(field.helpText) } : {}),
      visible: field.visible,
      requirement: field.requirement,
      editable_by: field.editableBy,
      ...(field.defaultValue !== undefined
        ? { default_value: structuredClone(field.defaultValue) }
        : {}),
      ...(field.vocabulary ? { vocabulary: structuredClone(field.vocabulary) } : {}),
    })),
    allowed_geometry_types: [...template.allowedGeometryTypes],
    default_location_privacy: template.defaultLocationPrivacy,
    publication_requires_consent: template.publicationRequiresConsent,
    publication_requires_rights_holder: template.publicationRequiresRightsHolder,
    created_by_user_id: template.createdByUserId,
    revision: template.revision,
    created_at: template.createdAt,
    updated_at: template.updatedAt,
  }
}

function deserializeProjectTemplate(template: ProjectTemplateData): ProjectTemplate {
  return assertValidProjectTemplate({
    id: template.id,
    projectId: template.project_id,
    name: structuredClone(template.name),
    fields: template.fields.map((field) => ({
      key: field.key,
      label: structuredClone(field.label),
      ...(field.help_text ? { helpText: structuredClone(field.help_text) } : {}),
      visible: field.visible,
      requirement: field.requirement,
      editableBy: field.editable_by,
      ...(field.default_value !== undefined
        ? { defaultValue: structuredClone(field.default_value) }
        : {}),
      ...(field.vocabulary ? { vocabulary: structuredClone(field.vocabulary) } : {}),
    })),
    allowedGeometryTypes: [...template.allowed_geometry_types],
    defaultLocationPrivacy: template.default_location_privacy,
    publicationRequiresConsent: template.publication_requires_consent,
    publicationRequiresRightsHolder: template.publication_requires_rights_holder,
    createdByUserId: template.created_by_user_id,
    revision: template.revision,
    createdAt: template.created_at,
    updatedAt: template.updated_at,
  })
}

function readme(input: CreateProjectBundleInput): string {
  return `Cesta portable project bundle\n\nProject: ${input.project.title.en ?? input.project.slug}\nSchema: ${CESTA_SCHEMA_VERSION}\nContent: ${input.contentMode}\n\nValidate cesta-project.json and manifests/sha256.txt before importing.\n`
}

function assetPath(item: Item, asset: AudioAsset): string {
  return `data/${portableId(item.id)}/${portableId(asset.id)}/${safeFilename(asset.originalFilename)}`
}

function attachmentPath(item: Item, attachment: MediaAttachment): string {
  return `data/${portableId(item.id)}/attachments/${portableId(attachment.id)}/${safeFilename(attachment.originalFilename)}`
}

/** The bytes a bundle carries for one Asset or attachment, if it carries them. */
export function projectBundlePayload(
  bundle: Pick<ImportedProjectBundle, 'descriptor' | 'files'>,
  kind: 'asset' | 'attachment',
  id: StableId,
): Uint8Array | undefined {
  const entry = bundle.descriptor.manifest.find(
    (candidate) =>
      candidate.kind === kind &&
      (kind === 'asset' ? candidate.asset_id : candidate.attachment_id) === id,
  )
  return entry ? bundle.files[entry.path] : undefined
}

async function manifestFor(
  files: Record<string, Uint8Array>,
  details: Map<string, Omit<ProjectBundleManifestEntry, 'path' | 'sha256' | 'size_bytes'>>,
): Promise<ProjectBundleManifestEntry[]> {
  const paths = Object.keys(files).sort()
  const digests = await Promise.all(paths.map((path) => sha256(files[path]!)))
  return paths.map((path, index) => ({
    path,
    sha256: digests[index]!,
    size_bytes: files[path]!.byteLength,
    ...(details.get(path) ?? { kind: 'metadata' as const }),
  }))
}

function manifestText(entries: ProjectBundleManifestEntry[]): string {
  return `${entries.map((entry) => `${entry.sha256}  ${entry.path}`).join('\n')}\n`
}

function validateRelationships(bundle: ImportedProjectBundle): void {
  const projectId = bundle.project.id
  if (bundle.projectTemplate.projectId !== projectId) {
    throw new ProjectBundleValidationError(['Project Template belongs to another Project.'])
  }
  if (bundle.activities.some((activity) => activity.projectId !== projectId)) {
    throw new ProjectBundleValidationError(['An Activity belongs to another Project.'])
  }
  if (bundle.items.some((item) => item.projectId !== projectId)) {
    throw new ProjectBundleValidationError(['An Item belongs to another Project.'])
  }
  const activityIds = new Set(bundle.activities.map((activity) => activity.id))
  if (bundle.items.some((item) => item.activityId && !activityIds.has(item.activityId))) {
    throw new ProjectBundleValidationError(['An Item references an Activity outside the bundle.'])
  }
}

function collectIdentity(
  project: Project,
  template: ProjectTemplate,
  activities: Activity[],
  items: Item[],
): ProjectBundleIdentity {
  const ids = new Set<StableId>([project.id, template.id, ...activities.map((entry) => entry.id)])
  const assetChecksums: Array<{ id: StableId; sha256: string }> = []
  const attachmentChecksums: Array<{ id: StableId; sha256: string }> = []
  for (const item of items) {
    ids.add(item.id)
    for (const attachment of item.attachments ?? []) {
      ids.add(attachment.id)
      attachmentChecksums.push({ id: attachment.id, sha256: attachment.sha256 })
    }
    for (const recipe of item.editRecipes ?? []) ids.add(recipe.id)
    for (const location of item.locations) ids.add(location.id)
    for (const asset of item.audioAssets) {
      ids.add(asset.id)
      assetChecksums.push({ id: asset.id, sha256: asset.sha256 })
    }
    for (const event of item.captureEvents) ids.add(event.id)
    for (const record of item.listeningRecords) {
      ids.add(record.id)
      for (const statement of record.statements) ids.add(statement.id)
      for (const annotation of record.annotations) ids.add(annotation.id)
    }
  }
  return {
    ids: [...ids].sort(),
    assetChecksums: assetChecksums.sort((left, right) => left.id.localeCompare(right.id)),
    attachmentChecksums: attachmentChecksums.sort((left, right) => left.id.localeCompare(right.id)),
  }
}

export async function createProjectBundle(
  input: CreateProjectBundleInput,
): Promise<CreatedProjectBundle> {
  if (input.projectTemplate.projectId !== input.project.id) {
    throw new Error('Project Template does not belong to the exported Project.')
  }
  const activities = input.activities
    .filter((activity) => activity.projectId === input.project.id)
    .sort((left, right) => left.id.localeCompare(right.id))
  const items = input.items
    .filter((item) => item.projectId === input.project.id)
    .sort((left, right) => left.id.localeCompare(right.id))
  const allAssets = items.flatMap((item) => item.audioAssets.map((asset) => ({ item, asset })))
  const managedAssets = allAssets.filter(({ asset }) => asset.role !== 'external_reference')
  const assetInputs = new Map((input.assets ?? []).map((asset) => [asset.assetId, asset.bytes]))
  if (assetInputs.size !== (input.assets ?? []).length) {
    throw new Error('Project bundle repeats an Asset payload.')
  }
  const allAttachments = items.flatMap((item) =>
    (item.attachments ?? []).map((attachment) => ({ item, attachment })),
  )
  const attachmentInputs = new Map(
    (input.attachments ?? []).map((attachment) => [attachment.attachmentId, attachment.bytes]),
  )
  if (attachmentInputs.size !== (input.attachments ?? []).length) {
    throw new Error('Project bundle repeats an attachment payload.')
  }
  if (input.contentMode === 'complete') {
    const missing = managedAssets.filter(({ asset }) => !assetInputs.has(asset.id))
    if (missing.length) {
      throw new Error(`Complete project bundle is missing ${missing.length} managed Assets.`)
    }
    const missingAttachments = allAttachments.filter(
      ({ attachment }) => !attachmentInputs.has(attachment.id),
    )
    if (missingAttachments.length) {
      throw new Error(
        `Complete project bundle is missing ${missingAttachments.length} attachments.`,
      )
    }
  }

  const files: Record<string, Uint8Array> = {}
  const details = new Map<
    string,
    Omit<ProjectBundleManifestEntry, 'path' | 'sha256' | 'size_bytes'>
  >()
  const projectData = serializeProject(input.project)
  const templateData = serializeProjectTemplate(input.projectTemplate)
  const activityData = activities.map(serializeActivity)
  const itemData = items.map((item) =>
    serializeItemSidecar(item, { attributionProfiles: input.attributionProfiles }),
  )

  files['metadata/project.json'] = utf8(canonicalJson(projectData))
  details.set('metadata/project.json', { kind: 'metadata' })
  files['metadata/project-template.json'] = utf8(canonicalJson(templateData))
  details.set('metadata/project-template.json', { kind: 'metadata' })
  if (input.attributionProfiles?.length) {
    files['metadata/attribution.json'] = utf8(
      canonicalJson(serializeAttributionProfiles(input.attributionProfiles)),
    )
    details.set('metadata/attribution.json', { kind: 'metadata' })
  }
  for (const [index, activity] of activities.entries()) {
    const path = `metadata/activities/${portableId(activity.id)}.json`
    files[path] = utf8(canonicalJson(activityData[index]))
    details.set(path, { kind: 'metadata' })
  }
  for (const [index, item] of items.entries()) {
    const path = `metadata/items/${portableId(item.id)}.cesta.json`
    files[path] = utf8(canonicalJson(itemData[index]))
    details.set(path, { kind: 'metadata', item_id: item.id })
  }
  files['exports/items.csv'] = utf8(projectItemsCsv(items))
  details.set('exports/items.csv', { kind: 'export' })
  files['exports/locations.geojson'] = utf8(canonicalJson(projectLocationsGeoJson(items)))
  details.set('exports/locations.geojson', { kind: 'export' })
  files['README.txt'] = utf8(readme(input))
  details.set('README.txt', { kind: 'documentation' })

  for (const { item, asset } of managedAssets) {
    const bytes = assetInputs.get(asset.id)
    if (!bytes) continue
    if (bytes.byteLength !== asset.fileSizeBytes || (await sha256(bytes)) !== asset.sha256) {
      throw new Error(`Asset payload does not match recorded size and checksum: ${asset.id}`)
    }
    const path = assetPath(item, asset)
    files[path] = bytes
    details.set(path, {
      kind: 'asset',
      item_id: item.id,
      asset_id: asset.id,
      asset_role: asset.role,
    })
  }
  for (const { item, attachment } of allAttachments) {
    const bytes = attachmentInputs.get(attachment.id)
    if (!bytes) continue
    if (
      bytes.byteLength !== attachment.fileSizeBytes ||
      (await sha256(bytes)) !== attachment.sha256
    ) {
      throw new Error(
        `Attachment payload does not match recorded size and checksum: ${attachment.id}`,
      )
    }
    const path = attachmentPath(item, attachment)
    files[path] = bytes
    details.set(path, { kind: 'attachment', item_id: item.id, attachment_id: attachment.id })
  }

  const manifest = await manifestFor(files, details)
  const omittedAssetIds = managedAssets
    .filter(({ asset }) => !assetInputs.has(asset.id))
    .map(({ asset }) => asset.id)
    .sort()
  const omittedAttachmentIds = allAttachments
    .filter(({ attachment }) => !attachmentInputs.has(attachment.id))
    .map(({ attachment }) => attachment.id)
    .sort()
  const descriptor: ProjectBundleDescriptor = {
    $schema: CESTA_PROJECT_BUNDLE_SCHEMA_URL,
    schema_version: CESTA_SCHEMA_VERSION,
    bundle_id: input.bundleId,
    exported_at: input.exportedAt ?? new Date().toISOString(),
    content_mode: input.contentMode,
    omitted_asset_ids: omittedAssetIds,
    omitted_attachment_ids: omittedAttachmentIds,
    project: projectData,
    project_template: templateData,
    activities: activityData,
    items: itemData,
    manifest,
  }
  const validation = await validateProjectBundle(descriptor)
  if (!validation.valid) throw new ProjectBundleValidationError(validation.issues)

  files['manifests/sha256.txt'] = utf8(manifestText(manifest))
  files['cesta-project.json'] = utf8(canonicalJson(descriptor))
  return { bytes: await createZip(files, input.limits), descriptor, files }
}

export async function readProjectBundle(
  archive: Uint8Array,
  options: ZipLimits & { acceptsAssetPayloads?: boolean } = {},
): Promise<ImportedProjectBundle> {
  const unzipped = await readZip(archive, options)
  const files: Record<string, Uint8Array> = { ...unzipped }
  const descriptorFile = files['cesta-project.json']
  const manifestFile = files['manifests/sha256.txt']
  if (!descriptorFile || !manifestFile) {
    throw new ProjectBundleValidationError(['Required descriptor or checksum manifest is missing.'])
  }
  let descriptor: ProjectBundleDescriptor
  try {
    descriptor = JSON.parse(decodeUtf8(descriptorFile)) as ProjectBundleDescriptor
  } catch {
    throw new ProjectBundleValidationError(['cesta-project.json is not valid UTF-8 JSON.'])
  }
  const validation = await validateProjectBundle(descriptor)
  if (!validation.valid) throw new ProjectBundleValidationError(validation.issues)
  if (
    options.acceptsAssetPayloads === false &&
    descriptor.manifest.some((entry) => entry.kind === 'asset' || entry.kind === 'attachment')
  ) {
    throw new ProjectBundleValidationError(['This destination can only import Project metadata.'])
  }
  options.onProgress?.('verifying')
  if (decodeUtf8(manifestFile) !== manifestText(descriptor.manifest)) {
    throw new ProjectBundleValidationError([
      'Checksum text manifest disagrees with the descriptor.',
    ])
  }

  const declaredPaths = new Set<string>()
  const digestResults = await Promise.all(
    descriptor.manifest.map(async (entry) => {
      if (declaredPaths.has(entry.path)) {
        throw new ProjectBundleValidationError([`Manifest repeats ${entry.path}.`])
      }
      declaredPaths.add(entry.path)
      const data = files[entry.path]
      if (!data) return `${entry.path} is missing.`
      if (data.byteLength !== entry.size_bytes) return `${entry.path} has the wrong size.`
      return (await sha256(data)) === entry.sha256 ? undefined : `${entry.path} failed SHA-256.`
    }),
  )
  const digestIssues = digestResults.filter((issue): issue is string => Boolean(issue))
  if (digestIssues.length) throw new ProjectBundleValidationError(digestIssues)
  const allowedPaths = new Set([...declaredPaths, 'cesta-project.json', 'manifests/sha256.txt'])
  const unexpected = Object.keys(files).filter((path) => !allowedPaths.has(path))
  if (unexpected.length) {
    throw new ProjectBundleValidationError([`Archive contains unmanifested file ${unexpected[0]}.`])
  }

  const project = deserializeProject(descriptor.project)
  const projectTemplate = deserializeProjectTemplate(descriptor.project_template)
  const activities = descriptor.activities.map(deserializeActivity)
  const items = await Promise.all(descriptor.items.map((item) => deserializeItemSidecar(item)))
  const imported: ImportedProjectBundle = {
    descriptor,
    project,
    projectTemplate,
    activities,
    items,
    files,
    identity: collectIdentity(project, projectTemplate, activities, items),
  }
  validateRelationships(imported)

  const canonicalFiles: Record<string, string> = {
    'metadata/project.json': canonicalJson(descriptor.project),
    'metadata/project-template.json': canonicalJson(descriptor.project_template),
  }
  for (const activity of descriptor.activities) {
    canonicalFiles[`metadata/activities/${portableId(activity.id)}.json`] = canonicalJson(activity)
  }
  for (const item of descriptor.items) {
    canonicalFiles[`metadata/items/${portableId(item.id)}.cesta.json`] = canonicalJson(item)
  }
  for (const [path, expected] of Object.entries(canonicalFiles)) {
    const actual = files[path]
    if (!actual || decodeUtf8(actual) !== expected) {
      throw new ProjectBundleValidationError([`${path} disagrees with cesta-project.json.`])
    }
  }

  const assets = new Map(
    items.flatMap((item) => item.audioAssets.map((asset) => [asset.id, asset])),
  )
  const manifestedAssetIds = new Set<StableId>()
  for (const entry of descriptor.manifest.filter((candidate) => candidate.kind === 'asset')) {
    if (!entry.asset_id || !entry.item_id) {
      throw new ProjectBundleValidationError([`${entry.path} lacks Asset manifest identity.`])
    }
    const asset = assets.get(entry.asset_id)
    if (!asset || asset.itemId !== entry.item_id || asset.role !== entry.asset_role) {
      throw new ProjectBundleValidationError([`${entry.path} does not match its Asset metadata.`])
    }
    if (asset.sha256 !== entry.sha256 || asset.fileSizeBytes !== entry.size_bytes) {
      throw new ProjectBundleValidationError([`${entry.path} disagrees with the Asset checksum.`])
    }
    manifestedAssetIds.add(asset.id)
  }
  const expectedManagedAssets = [...assets.values()].filter(
    (asset) => asset.role !== 'external_reference',
  )
  const missingAssetIds = expectedManagedAssets
    .filter((asset) => !manifestedAssetIds.has(asset.id))
    .map((asset) => asset.id)
    .sort()
  if (canonicalJson(missingAssetIds) !== canonicalJson(descriptor.omitted_asset_ids)) {
    throw new ProjectBundleValidationError(['Omitted Asset list does not match archive contents.'])
  }
  if (descriptor.content_mode === 'complete' && missingAssetIds.length) {
    throw new ProjectBundleValidationError(['Complete bundle omits managed Asset content.'])
  }

  const attachments = new Map(
    items.flatMap((item) =>
      (item.attachments ?? []).map((attachment) => [attachment.id, attachment] as const),
    ),
  )
  const manifestedAttachmentIds = new Set<StableId>()
  for (const entry of descriptor.manifest.filter((candidate) => candidate.kind === 'attachment')) {
    if (!entry.attachment_id || !entry.item_id) {
      throw new ProjectBundleValidationError([`${entry.path} lacks attachment manifest identity.`])
    }
    const attachment = attachments.get(entry.attachment_id)
    if (!attachment || attachment.itemId !== entry.item_id) {
      throw new ProjectBundleValidationError([
        `${entry.path} does not match its attachment metadata.`,
      ])
    }
    if (attachment.sha256 !== entry.sha256 || attachment.fileSizeBytes !== entry.size_bytes) {
      throw new ProjectBundleValidationError([
        `${entry.path} disagrees with the attachment checksum.`,
      ])
    }
    manifestedAttachmentIds.add(attachment.id)
  }
  // Bundles written before attachments travelled have no omitted list; they
  // carried none, and their attachment records import as references.
  if (descriptor.omitted_attachment_ids) {
    const missingAttachmentIds = [...attachments.keys()]
      .filter((id) => !manifestedAttachmentIds.has(id))
      .sort()
    if (canonicalJson(missingAttachmentIds) !== canonicalJson(descriptor.omitted_attachment_ids)) {
      throw new ProjectBundleValidationError([
        'Omitted attachment list does not match archive contents.',
      ])
    }
    if (descriptor.content_mode === 'complete' && missingAttachmentIds.length) {
      throw new ProjectBundleValidationError(['Complete bundle omits attachment content.'])
    }
  } else if (manifestedAttachmentIds.size) {
    throw new ProjectBundleValidationError(['Attachment payloads need an omitted attachment list.'])
  }
  return imported
}

export async function importProjectBundle(
  archive: Uint8Array,
  target: ProjectBundleImportTarget,
  options: ZipLimits = {},
): Promise<ImportedProjectBundle> {
  const bundle = await readProjectBundle(archive, {
    ...options,
    ...(target.acceptsAssetPayloads === undefined
      ? {}
      : { acceptsAssetPayloads: target.acceptsAssetPayloads }),
  })
  if (options.signal?.aborted)
    throw new DOMException('Cesta archive operation was canceled.', 'AbortError')
  const conflicts = await target.findConflictingIds(bundle.identity.ids)
  if (conflicts.length) {
    throw new ProjectBundleValidationError([
      `Import conflicts with ${conflicts.length} existing stable identifiers.`,
    ])
  }
  if (options.signal?.aborted)
    throw new DOMException('Cesta archive operation was canceled.', 'AbortError')
  options.onProgress?.('committing')
  await target.commit(bundle)
  return bundle
}
