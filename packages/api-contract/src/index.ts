import appPackage from '../package.json' with { type: 'json' }
import type {
  Activity,
  DownloadPolicy,
  EditOperation,
  EditRecipeOutput,
  GeoJsonGeometry,
  ItemStatus,
  Locale,
  LocationPrivacy,
  LocationRole,
  LocationSource,
  ProjectRole,
  ProjectTemplate,
  RightsRecord,
  StableId,
  Visibility,
} from '@cesta/domain'

export interface ApiErrorEnvelope {
  error: {
    code: string
    message: string
    details?: unknown
    requestId?: string
  }
}

export interface AcceptInvitationRequest {
  token: string
  displayName: string
  locale?: Locale
  /** Random per-device secret; with it the device can renew the session later. */
  deviceKey?: string
}

/** Renews an invited member's session on the device that signed in with an invitation. */
export interface RenewSessionRequest {
  projectId: StableId
  deviceKey: string
}

/** Optional body of `DELETE /auth/session`: also stop this device's key from renewing. */
export interface RevokeSessionRequest {
  projectId: StableId
  deviceKey: string
}

export interface CreateInvitationRequest {
  email: string
  role: ProjectRole
}

export interface CreateItemRequest {
  projectId: StableId
  activityId?: StableId
  title: string
  summary?: string
  visibility?: Visibility
  language?: Locale
  tags?: string[]
  locations?: Array<{
    role: LocationRole
    label: string
    geometry?: GeoJsonGeometry
    publicGeometry?: GeoJsonGeometry
    source: LocationSource
    privacy: LocationPrivacy
    accuracyM?: number
    altitudeM?: number
    municipality?: string
    administrativeArea?: string
    countryCode?: string
    notes?: string
  }>
  rights?: {
    rightsHolder?: string
    license?: string
    consentStatus?: 'not_required' | 'pending' | 'granted' | 'restricted' | 'withdrawn' | 'unknown'
    sensitivity?: 'normal' | 'personal' | 'community' | 'ecological' | 'confidential'
    publicationAllowed?: boolean
    machineProcessingAllowed?: boolean
    publicLocationPolicy?: LocationPrivacy
    downloadPolicy?: DownloadPolicy
    notes?: string
  }
}

export interface CreateUploadRequest {
  originalFilename: string
  declaredMimeType: string
  sizeBytes: number
  sha256: string
}

export interface RevisionRequest {
  expectedRevision: number
}

export interface ResearchMcpRequest {
  jsonrpc: '2.0'
  id?: string | number
  method: 'server/discover' | 'tools/list' | 'tools/call'
  params?: Record<string, unknown>
}

export interface ReviewItemRequest extends RevisionRequest {
  decision: 'approved' | 'changes_requested'
  note?: string
}

export interface UpdateProjectTemplateRequest {
  expectedRevision: number
  name: ProjectTemplate['name']
  fields: ProjectTemplate['fields']
  allowedGeometryTypes: ProjectTemplate['allowedGeometryTypes']
  defaultLocationPrivacy: ProjectTemplate['defaultLocationPrivacy']
  publicationRequiresConsent: boolean
  publicationRequiresRightsHolder: boolean
}

export interface CreateActivityRequest {
  projectId: StableId
  title: Activity['title']
  description?: Activity['description']
  startsAt?: string
  endsAt?: string
  timeZone?: string
  placeLabel?: string
  municipality?: string
  defaultTags?: string[]
  defaultVisibility?: Visibility
  defaultRights?: Partial<RightsRecord>
  instructions?: Activity['instructions']
  route?: GeoJsonGeometry
}

export interface BulkUpdateItemsRequest {
  items: Array<{ itemId: StableId; expectedRevision: number }>
  activityId?: StableId
  addTags?: string[]
  removeTags?: string[]
  visibility?: Visibility
  rights?: Partial<RightsRecord>
  customFields?: Record<string, unknown>
}

export interface CreateEditRecipeRequest extends RevisionRequest {
  sourceAssetId?: StableId
  previousVersionId?: StableId
  name: string
  operations: EditOperation[]
  output: EditRecipeOutput
}

export interface ListItemsQuery {
  projectId: StableId
  text?: string
  status?: ItemStatus
  visibility?: Visibility
  ownerUserId?: StableId
  tag?: string
  updatedFrom?: string
  updatedTo?: string
  bbox?: string
  locationRole?: LocationRole
  cursor?: string
  limit?: string
}

/** A Location sent to the Shared Pool keeps the id it has on the device. */
export type PoolLocationInput = NonNullable<CreateItemRequest['locations']>[number] & {
  id: StableId
}

/**
 * Create or update a Shared Pool Item under the id it has on the device (decision D4).
 * `expectedRevision` is required to update an existing Item and absent to create one.
 */
export interface UpsertPoolItemRequest {
  locationMode?: 'preserve' | 'generalized'
  projectId: StableId
  expectedRevision?: number
  title: string
  summary: string
  visibility: Visibility
  language: Locale
  tags: string[]
  locations: PoolLocationInput[]
  rights: NonNullable<CreateItemRequest['rights']>
}

export interface JoinPoolRequest {
  code: string
  displayName: string
  locale?: Locale
  /** A random per-device secret; joining again with it reuses the same participant. */
  deviceKey?: string
}

export interface CreateWorkshopCodeRequest {
  label?: string
  expiresInHours?: number
  maxUses?: number
}

export interface PoolInfo {
  service: 'cesta-api'
  version: string
  mode: 'shared-pool'
  transport: 'http-lan'
  secureContextRecommended: boolean
  /** Public address of the Cesta web app that participants open; set by the host. */
  appOrigin?: string
}

export interface WorkshopCodeResponse {
  code: string
  projectId: StableId
  label?: string
  expiresAt: string
  maxUses: number
}

/** Query of `POST /items/{itemId}/attachments`; the body is the file as application/octet-stream. */
export interface AddAttachmentQuery {
  expectedRevision: number
  filename: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
  kind?: 'image' | 'sketch' | 'document'
  visibility?: Visibility
  caption?: string
  altText?: string
  isCover?: boolean
  sha256?: string
}

export interface UpdateAttachmentRequest {
  expectedRevision: number
  kind?: 'image' | 'sketch' | 'document'
  visibility?: Visibility
  caption?: string
  altText?: string
  isCover?: boolean
}

export const ATTACHMENT_MAX_SIZE_BYTES = 25 * 1024 * 1024

export const WORKSHOP_CODE_PATTERN = '^[A-Za-z0-9-]{4,32}$'
export const DEVICE_KEY_PATTERN = '^[A-Za-z0-9_-]{32,128}$'

const stableIdPattern =
  '^urn:uuid:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
const sha256Pattern = '^[a-f0-9]{64}$'

export const requestSchemas = {
  acceptInvitation: {
    type: 'object',
    additionalProperties: false,
    required: ['token', 'displayName'],
    properties: {
      token: { type: 'string', minLength: 32, maxLength: 256 },
      displayName: { type: 'string', minLength: 2, maxLength: 120 },
      locale: { type: 'string', enum: ['en', 'es'] },
      deviceKey: { type: 'string', pattern: DEVICE_KEY_PATTERN },
    },
  },
  renewSession: {
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'deviceKey'],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      deviceKey: { type: 'string', pattern: DEVICE_KEY_PATTERN },
    },
  },
  revokeSession: {
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'deviceKey'],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      deviceKey: { type: 'string', pattern: DEVICE_KEY_PATTERN },
    },
  },
  createInvitation: {
    type: 'object',
    additionalProperties: false,
    required: ['email', 'role'],
    properties: {
      email: { type: 'string', format: 'email', maxLength: 320 },
      role: {
        type: 'string',
        enum: ['administrator', 'coordinator', 'facilitator', 'contributor', 'cataloger', 'viewer'],
      },
    },
  },
  createItem: {
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'title'],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      activityId: { type: 'string', pattern: stableIdPattern },
      title: { type: 'string', minLength: 1, maxLength: 500 },
      summary: { type: 'string', maxLength: 20_000 },
      visibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      language: { type: 'string', enum: ['en', 'es'] },
      tags: {
        type: 'array',
        maxItems: 100,
        items: { type: 'string', minLength: 1, maxLength: 120 },
      },
      locations: {
        type: 'array',
        maxItems: 100,
        items: { $ref: '#/components/schemas/NewLocation' },
      },
      rights: { $ref: '#/components/schemas/RightsInput' },
    },
  },
  withdrawPoolItem: {
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'expectedRevision'],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      expectedRevision: { type: 'integer', minimum: 1 },
    },
  },
  upsertPoolItem: {
    type: 'object',
    additionalProperties: false,
    required: [
      'projectId',
      'title',
      'summary',
      'visibility',
      'language',
      'tags',
      'locations',
      'rights',
    ],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      expectedRevision: { type: 'integer', minimum: 1 },
      locationMode: { type: 'string', enum: ['preserve', 'generalized'] },
      title: { type: 'string', minLength: 1, maxLength: 500 },
      summary: { type: 'string', maxLength: 20_000 },
      visibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      language: { type: 'string', enum: ['en', 'es'] },
      tags: {
        type: 'array',
        maxItems: 100,
        items: { type: 'string', minLength: 1, maxLength: 120 },
      },
      locations: {
        type: 'array',
        maxItems: 100,
        items: { $ref: '#/components/schemas/PoolLocation' },
      },
      rights: { $ref: '#/components/schemas/RightsInput' },
    },
  },
  joinPool: {
    type: 'object',
    additionalProperties: false,
    required: ['code', 'displayName'],
    properties: {
      code: { type: 'string', pattern: WORKSHOP_CODE_PATTERN },
      displayName: { type: 'string', minLength: 2, maxLength: 120 },
      locale: { type: 'string', enum: ['en', 'es'] },
      deviceKey: { type: 'string', pattern: DEVICE_KEY_PATTERN },
    },
  },
  createWorkshopCode: {
    type: 'object',
    additionalProperties: false,
    properties: {
      label: { type: 'string', maxLength: 120 },
      expiresInHours: { type: 'integer', minimum: 1, maximum: 24 },
      maxUses: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  createUpload: {
    type: 'object',
    additionalProperties: false,
    required: ['originalFilename', 'declaredMimeType', 'sizeBytes', 'sha256'],
    properties: {
      originalFilename: { type: 'string', minLength: 1, maxLength: 1024 },
      declaredMimeType: { type: 'string', minLength: 3, maxLength: 128 },
      sizeBytes: { type: 'integer', minimum: 1 },
      sha256: { type: 'string', pattern: sha256Pattern },
    },
  },
  revision: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedRevision'],
    properties: { expectedRevision: { type: 'integer', minimum: 1 } },
  },
  addAttachmentQuery: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedRevision', 'filename', 'mimeType'],
    properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      filename: { type: 'string', minLength: 1, maxLength: 1024 },
      mimeType: {
        type: 'string',
        enum: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      },
      kind: { type: 'string', enum: ['image', 'sketch', 'document'] },
      visibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      caption: { type: 'string', maxLength: 2_000 },
      altText: { type: 'string', maxLength: 2_000 },
      isCover: { type: 'boolean' },
      sha256: { type: 'string', pattern: sha256Pattern },
    },
  },
  updateAttachment: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedRevision'],
    properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      kind: { type: 'string', enum: ['image', 'sketch', 'document'] },
      visibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      caption: { type: 'string', maxLength: 2_000 },
      altText: { type: 'string', maxLength: 2_000 },
      isCover: { type: 'boolean' },
    },
  },
  researchMcp: {
    type: 'object',
    additionalProperties: false,
    required: ['jsonrpc', 'method'],
    properties: {
      jsonrpc: { const: '2.0' },
      id: { type: ['string', 'number'] },
      method: { enum: ['server/discover', 'tools/list', 'tools/call'] },
      params: { type: 'object' },
    },
  },
  reviewItem: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedRevision', 'decision'],
    properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      decision: { type: 'string', enum: ['approved', 'changes_requested'] },
      note: { type: 'string', maxLength: 10_000 },
    },
  },
  updateProjectTemplate: {
    type: 'object',
    additionalProperties: false,
    required: [
      'expectedRevision',
      'name',
      'fields',
      'allowedGeometryTypes',
      'defaultLocationPrivacy',
      'publicationRequiresConsent',
      'publicationRequiresRightsHolder',
    ],
    properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      name: {
        type: 'object',
        additionalProperties: false,
        required: ['en', 'es'],
        properties: {
          en: { type: 'string', minLength: 1, maxLength: 200 },
          es: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
      fields: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'label', 'visible', 'requirement', 'editableBy'],
          properties: {
            key: { type: 'string', minLength: 1, maxLength: 200 },
            label: {
              type: 'object',
              additionalProperties: false,
              required: ['en', 'es'],
              properties: {
                en: { type: 'string', minLength: 1, maxLength: 200 },
                es: { type: 'string', minLength: 1, maxLength: 200 },
              },
            },
            helpText: { type: 'object' },
            visible: { type: 'boolean' },
            requirement: { type: 'string', enum: ['optional', 'submission', 'publication'] },
            editableBy: { type: 'string', enum: ['participant', 'coordinator'] },
            defaultValue: {},
            vocabulary: { type: 'array', maxItems: 500, items: { type: 'object' } },
          },
        },
      },
      allowedGeometryTypes: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { type: 'string', enum: ['Point', 'LineString', 'Polygon', 'MultiPolygon'] },
      },
      defaultLocationPrivacy: {
        type: 'string',
        enum: ['exact', 'blurred', 'area_only', 'hidden'],
      },
      publicationRequiresConsent: { type: 'boolean' },
      publicationRequiresRightsHolder: { type: 'boolean' },
    },
  },
  createActivity: {
    type: 'object',
    additionalProperties: false,
    required: ['projectId', 'title'],
    properties: {
      projectId: { type: 'string', pattern: stableIdPattern },
      title: { type: 'object' },
      description: { type: 'object' },
      startsAt: { type: 'string', format: 'date-time' },
      endsAt: { type: 'string', format: 'date-time' },
      timeZone: { type: 'string', maxLength: 100 },
      placeLabel: { type: 'string', maxLength: 500 },
      municipality: { type: 'string', maxLength: 500 },
      defaultTags: {
        type: 'array',
        maxItems: 100,
        items: { type: 'string', minLength: 1, maxLength: 120 },
      },
      defaultVisibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      defaultRights: { $ref: '#/components/schemas/RightsInput' },
      instructions: { type: 'object' },
      route: { $ref: '#/components/schemas/GeoJsonGeometry' },
    },
  },
  bulkUpdateItems: {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['itemId', 'expectedRevision'],
          properties: {
            itemId: { type: 'string', pattern: stableIdPattern },
            expectedRevision: { type: 'integer', minimum: 1 },
          },
        },
      },
      activityId: { type: 'string', pattern: stableIdPattern },
      addTags: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1 } },
      removeTags: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1 } },
      visibility: {
        type: 'string',
        enum: ['private', 'project', 'link', 'public', 'restricted'],
      },
      rights: { $ref: '#/components/schemas/RightsInput' },
      customFields: { type: 'object' },
    },
  },
  createEditRecipe: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedRevision', 'name', 'operations', 'output'],
    properties: {
      expectedRevision: { type: 'integer', minimum: 1 },
      sourceAssetId: { type: 'string', pattern: stableIdPattern },
      previousVersionId: { type: 'string', pattern: stableIdPattern },
      name: { type: 'string', minLength: 1, maxLength: 200 },
      operations: {
        type: 'array',
        maxItems: 12,
        items: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'startMs', 'endMs'],
              properties: {
                type: { const: 'trim' },
                startMs: { type: 'number', minimum: 0 },
                endMs: { type: 'number', exclusiveMinimum: 0 },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'durationMs', 'curve'],
              properties: {
                type: { enum: ['fade_in', 'fade_out'] },
                durationMs: { type: 'number', minimum: 0 },
                curve: { enum: ['linear', 'qsin', 'exp'] },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'highpass', 'bands', 'lowpass'],
              properties: {
                type: { const: 'eq' },
                highpass: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['enabled', 'frequencyHz'],
                  properties: {
                    enabled: { type: 'boolean' },
                    frequencyHz: { type: 'number', minimum: 20, maximum: 20_000 },
                  },
                },
                bands: {
                  type: 'array',
                  maxItems: 6,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['enabled', 'frequencyHz', 'gainDb', 'q'],
                    properties: {
                      enabled: { type: 'boolean' },
                      frequencyHz: { type: 'number', minimum: 20, maximum: 20_000 },
                      gainDb: { type: 'number', minimum: -18, maximum: 18 },
                      q: { type: 'number', minimum: 0.2, maximum: 12 },
                    },
                  },
                },
                lowpass: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['enabled', 'frequencyHz'],
                  properties: {
                    enabled: { type: 'boolean' },
                    frequencyHz: { type: 'number', minimum: 20, maximum: 20_000 },
                  },
                },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'db'],
              properties: {
                type: { const: 'gain' },
                db: { type: 'number', minimum: -60, maximum: 24 },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'channels'],
              properties: {
                type: { const: 'channel_select' },
                channels: {
                  type: 'array',
                  minItems: 1,
                  uniqueItems: true,
                  items: { type: 'integer', minimum: 1 },
                },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'strategy'],
              properties: {
                type: { const: 'mono_downmix' },
                strategy: { enum: ['average', 'left', 'right'] },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'targetDbfs'],
              properties: {
                type: { const: 'peak_normalize' },
                targetDbfs: { type: 'number', minimum: -30, maximum: 0 },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'integratedLufs', 'truePeakDbtp', 'mode'],
              properties: {
                type: { const: 'loudness_normalize' },
                integratedLufs: { type: 'number', minimum: -36, maximum: -5 },
                truePeakDbtp: { type: 'number', minimum: -9, maximum: 0 },
                mode: { const: 'two_pass' },
              },
            },
          ],
        },
      },
      output: {
        type: 'object',
        additionalProperties: false,
        required: ['container', 'sampleRatePolicy', 'channelPolicy'],
        properties: {
          container: { enum: ['wav', 'flac', 'mp3', 'm4a', 'ogg'] },
          codec: { type: 'string', minLength: 1 },
          sampleRatePolicy: { enum: ['preserve', '44100', '48000', '96000'] },
          channelPolicy: { enum: ['preserve', 'mono', 'stereo'] },
        },
      },
    },
  },
} as const

export const componentSchemas = {
  Error: {
    type: 'object',
    additionalProperties: false,
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'message'],
        properties: {
          code: { type: 'string' },
          message: { type: 'string' },
          details: {},
          requestId: { type: 'string' },
        },
      },
    },
  },
  McpResponse: {
    type: 'object',
    required: ['jsonrpc', 'id'],
    properties: {
      jsonrpc: { const: '2.0' },
      id: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
      result: {},
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'integer' },
          message: { type: 'string' },
          data: {},
        },
      },
    },
  },
  GeoJsonGeometry: {
    type: 'object',
    required: ['type', 'coordinates'],
    properties: {
      type: { type: 'string', enum: ['Point', 'LineString', 'Polygon', 'MultiPolygon'] },
      coordinates: { type: 'array' },
    },
  },
  NewLocation: {
    type: 'object',
    additionalProperties: false,
    required: ['role', 'label', 'source', 'privacy'],
    properties: {
      role: {
        type: 'string',
        enum: [
          'capture',
          'listening',
          'activity_route',
          'representative',
          'publication',
          'source_described',
          'other',
        ],
      },
      label: { type: 'string', minLength: 1, maxLength: 500 },
      geometry: { $ref: '#/components/schemas/GeoJsonGeometry' },
      publicGeometry: { $ref: '#/components/schemas/GeoJsonGeometry' },
      source: { type: 'string', enum: ['manual', 'device', 'embedded', 'inherited', 'import'] },
      privacy: { type: 'string', enum: ['exact', 'blurred', 'area_only', 'hidden'] },
      accuracyM: { type: 'number', minimum: 0 },
      altitudeM: { type: 'number' },
      municipality: { type: 'string' },
      administrativeArea: { type: 'string' },
      countryCode: { type: 'string', minLength: 2, maxLength: 2 },
      notes: { type: 'string' },
    },
  },
  PoolLocation: {
    type: 'object',
    additionalProperties: false,
    required: ['id', 'role', 'label', 'source', 'privacy'],
    properties: {
      id: { type: 'string', pattern: stableIdPattern },
      role: {
        type: 'string',
        enum: [
          'capture',
          'listening',
          'activity_route',
          'representative',
          'publication',
          'source_described',
          'other',
        ],
      },
      label: { type: 'string', minLength: 1, maxLength: 500 },
      geometry: { $ref: '#/components/schemas/GeoJsonGeometry' },
      publicGeometry: { $ref: '#/components/schemas/GeoJsonGeometry' },
      source: { type: 'string', enum: ['manual', 'device', 'embedded', 'inherited', 'import'] },
      privacy: { type: 'string', enum: ['exact', 'blurred', 'area_only', 'hidden'] },
      accuracyM: { type: 'number', minimum: 0 },
      altitudeM: { type: 'number' },
      municipality: { type: 'string' },
      administrativeArea: { type: 'string' },
      countryCode: { type: 'string', minLength: 2, maxLength: 2 },
      notes: { type: 'string' },
    },
  },
  PoolInfo: {
    type: 'object',
    required: ['service', 'version', 'mode', 'transport', 'secureContextRecommended'],
    properties: {
      service: { const: 'cesta-api' },
      version: { type: 'string' },
      mode: { const: 'shared-pool' },
      transport: { const: 'http-lan' },
      secureContextRecommended: { type: 'boolean' },
      appOrigin: { type: 'string', format: 'uri' },
    },
  },
  WorkshopCode: {
    type: 'object',
    required: ['code', 'projectId', 'expiresAt', 'maxUses'],
    properties: {
      code: { type: 'string', pattern: WORKSHOP_CODE_PATTERN },
      projectId: { type: 'string', pattern: stableIdPattern },
      label: { type: 'string' },
      expiresAt: { type: 'string', format: 'date-time' },
      maxUses: { type: 'integer', minimum: 1 },
    },
  },
  WorkshopCodeEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/WorkshopCode' } },
  },
  RightsInput: {
    type: 'object',
    additionalProperties: false,
    properties: {
      rightsHolder: { type: 'string' },
      license: { type: 'string' },
      consentStatus: {
        type: 'string',
        enum: ['not_required', 'pending', 'granted', 'restricted', 'withdrawn', 'unknown'],
      },
      sensitivity: {
        type: 'string',
        enum: ['normal', 'personal', 'community', 'ecological', 'confidential'],
      },
      publicationAllowed: { type: 'boolean' },
      machineProcessingAllowed: { type: 'boolean' },
      publicLocationPolicy: { type: 'string', enum: ['exact', 'blurred', 'area_only', 'hidden'] },
      downloadPolicy: {
        type: 'string',
        enum: ['public_original', 'pool_only', 'preview_only', 'none'],
      },
      notes: { type: 'string' },
    },
  },
  Session: {
    type: 'object',
    required: ['principal', 'projectId', 'role', 'sessionToken', 'expiresAt'],
    properties: {
      principal: { type: 'object' },
      projectId: { type: 'string', pattern: stableIdPattern },
      role: { type: 'string' },
      sessionToken: { type: 'string', writeOnly: true },
      expiresAt: { type: 'string', format: 'date-time' },
      renewable: {
        type: 'boolean',
        description: 'Present when a device key was sent; true when this device can renew.',
      },
    },
  },
  Item: { type: 'object', description: 'A private Cesta Item aggregate for an authorized role.' },
  ItemProjection: {
    type: 'object',
    description: 'A privacy-reduced projection with no original object key or exact-only geometry.',
  },
  ItemSidecar: {
    type: 'object',
    description: 'The canonical Cesta JSON sidecar shape shared with desktop export.',
  },
  Project: { type: 'object' },
  ProjectTemplate: { type: 'object' },
  Activity: { type: 'object' },
  InvitationResult: {
    type: 'object',
    required: ['invitation', 'token'],
    properties: {
      invitation: { type: 'object' },
      token: { type: 'string', writeOnly: true },
    },
  },
  Upload: { type: 'object' },
  UploadPart: {
    type: 'object',
    required: ['partNumber', 'sizeBytes', 'sha256'],
    properties: {
      partNumber: { type: 'integer' },
      sizeBytes: { type: 'integer' },
      sha256: { type: 'string', pattern: sha256Pattern },
    },
  },
  Job: { type: 'object' },
  AuditEvent: { type: 'object' },
  SessionEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Session' } },
  },
  InvitationEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/InvitationResult' } },
  },
  ItemEnvelope: {
    type: 'object',
    required: ['data'],
    properties: {
      data: {
        anyOf: [
          { $ref: '#/components/schemas/Item' },
          { $ref: '#/components/schemas/ItemProjection' },
        ],
      },
    },
  },
  PublicItemEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/ItemProjection' } },
  },
  PublicProjectPageEnvelope: {
    type: 'object',
    required: ['data'],
    properties: {
      data: {
        type: 'object',
        required: ['project', 'items'],
        properties: {
          project: { $ref: '#/components/schemas/Project' },
          items: { type: 'array', items: { $ref: '#/components/schemas/ItemProjection' } },
        },
      },
    },
  },
  PublicItemPage: {
    type: 'object',
    required: ['data', 'total'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/ItemProjection' } },
      total: { type: 'integer', minimum: 0 },
    },
  },
  PublicDataset: {
    type: 'object',
    description: 'Static publication-only Project dataset with generalized geometry.',
  },
  UploadEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Upload' } },
  },
  UploadPartEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/UploadPart' } },
  },
  JobEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Job' } },
  },
  ProjectTemplateEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/ProjectTemplate' } },
  },
  ActivityEnvelope: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Activity' } },
  },
  ProjectPage: {
    type: 'object',
    required: ['data', 'total'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/Project' } },
      total: { type: 'integer', minimum: 0 },
    },
  },
  ItemPage: {
    type: 'object',
    required: ['data', 'total'],
    properties: {
      data: {
        type: 'array',
        items: {
          anyOf: [
            { $ref: '#/components/schemas/Item' },
            { $ref: '#/components/schemas/ItemProjection' },
          ],
        },
      },
      total: { type: 'integer', minimum: 0 },
      nextCursor: { type: 'string', pattern: stableIdPattern },
    },
  },
  ActivityPage: {
    type: 'object',
    required: ['data', 'total'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/Activity' } },
      total: { type: 'integer', minimum: 0 },
    },
  },
  AuditPage: {
    type: 'object',
    required: ['data', 'total'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/AuditEvent' } },
      total: { type: 'integer', minimum: 0 },
    },
  },
} as const

export const fastifyRequestSchemas = {
  ...requestSchemas,
  createItem: {
    ...requestSchemas.createItem,
    properties: {
      ...requestSchemas.createItem.properties,
      locations: {
        type: 'array',
        maxItems: 100,
        items: {
          ...componentSchemas.NewLocation,
          properties: {
            ...componentSchemas.NewLocation.properties,
            geometry: componentSchemas.GeoJsonGeometry,
            publicGeometry: componentSchemas.GeoJsonGeometry,
          },
        },
      },
      rights: componentSchemas.RightsInput,
    },
  },
  createActivity: {
    ...requestSchemas.createActivity,
    properties: {
      ...requestSchemas.createActivity.properties,
      defaultRights: componentSchemas.RightsInput,
      route: componentSchemas.GeoJsonGeometry,
    },
  },
  bulkUpdateItems: {
    ...requestSchemas.bulkUpdateItems,
    properties: {
      ...requestSchemas.bulkUpdateItems.properties,
      rights: componentSchemas.RightsInput,
    },
  },
  upsertPoolItem: {
    ...requestSchemas.upsertPoolItem,
    properties: {
      ...requestSchemas.upsertPoolItem.properties,
      locations: {
        type: 'array',
        maxItems: 100,
        items: {
          ...componentSchemas.PoolLocation,
          properties: {
            ...componentSchemas.PoolLocation.properties,
            geometry: componentSchemas.GeoJsonGeometry,
            publicGeometry: componentSchemas.GeoJsonGeometry,
          },
        },
      },
      rights: componentSchemas.RightsInput,
    },
  },
} as const

const errorResponses = {
  '400': {
    description: 'Invalid request',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '401': {
    description: 'Authentication required',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '403': {
    description: 'Permission denied',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '404': {
    description: 'Resource not found',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
  '409': {
    description: 'State or revision conflict',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  },
} as const

const bearerSecurity = [{ bearerSession: [] }]

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Cesta API',
    version: appPackage.version,
    description:
      'Invite-only hosted API for preserving, reviewing, publishing, exporting, and explicitly authorized research access to Cesta records.',
    license: { name: 'AGPL-3.0-or-later' },
  },
  servers: [{ url: '/api/v1' }],
  tags: [
    { name: 'system' },
    { name: 'authentication' },
    { name: 'projects' },
    { name: 'activities' },
    { name: 'items' },
    { name: 'uploads' },
    { name: 'attachments' },
    { name: 'jobs' },
    { name: 'audit' },
    { name: 'research' },
    { name: 'public' },
    { name: 'exports' },
    { name: 'assets' },
    { name: 'pool' },
  ],
  paths: {
    '/ready': {
      get: {
        tags: ['system'],
        operationId: 'getReadiness',
        responses: {
          '200': { description: 'Ready' },
          '503': { description: 'Dependencies unavailable' },
        },
      },
    },
    '/health': {
      get: {
        tags: ['system'],
        operationId: 'getHealth',
        responses: { '200': { description: 'Healthy' } },
      },
    },
    '/openapi.json': {
      get: {
        tags: ['system'],
        operationId: 'getOpenApi',
        responses: { '200': { description: 'OpenAPI 3.1 document' } },
      },
    },
    '/pool/info': {
      get: {
        tags: ['pool', 'system'],
        operationId: 'getPoolInfo',
        responses: {
          '200': {
            description: 'Shared Pool service description, including the configured app origin',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/PoolInfo' } },
            },
          },
        },
      },
    },
    '/pool/join': {
      post: {
        tags: ['pool', 'authentication'],
        operationId: 'joinPool',
        description:
          'Join a Project as a contributor with a workshop code. The code must be unrevoked, unexpired and under its use limit, and its issuer must still coordinate the Project. Joining again with the same deviceKey reuses the participant and does not count as a new use. Rate limited per client address.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.joinPool } },
        },
        responses: {
          '201': {
            description: 'Participant session created',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/SessionEnvelope' } },
            },
          },
          '410': {
            description: 'Workshop code expired',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          '429': {
            description: 'Too many join attempts from this address',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
          },
          ...errorResponses,
        },
      },
    },
    '/pool/items/{itemId}/withdrawal': {
      post: {
        tags: ['pool', 'items'],
        operationId: 'withdrawPoolItem',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.withdrawPoolItem } },
        },
        responses: {
          '200': { description: 'Withdrawal receipt with Item id, revision and time' },
          ...errorResponses,
        },
      },
    },
    '/pool/items/{itemId}': {
      put: {
        tags: ['pool', 'items'],
        operationId: 'upsertPoolItem',
        description:
          'Create a Shared Pool Item under the id it has on the device, or update it when expectedRevision matches. Only metadata is written; audio and attachments are not part of this route.',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.upsertPoolItem } },
        },
        responses: {
          '200': {
            description: 'Item updated, or unchanged when the metadata already matched',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          '201': {
            description: 'Item created',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects/{projectId}/workshop-codes': {
      post: {
        tags: ['pool', 'projects'],
        operationId: 'createWorkshopCode',
        description:
          'Issue a short-lived workshop join code. Administrators and coordinators only.',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createWorkshopCode } },
        },
        responses: {
          '201': {
            description: 'Workshop code created; the code is returned once',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/WorkshopCodeEnvelope' },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects/{projectId}/workshop-codes/{code}': {
      delete: {
        tags: ['pool', 'projects'],
        operationId: 'revokeWorkshopCode',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/ProjectId' },
          {
            name: 'code',
            in: 'path',
            required: true,
            schema: { type: 'string', pattern: WORKSHOP_CODE_PATTERN },
          },
        ],
        responses: { '204': { description: 'Workshop code revoked' }, ...errorResponses },
      },
    },
    '/research/mcp': {
      post: {
        tags: ['research'],
        operationId: 'callResearchMcp',
        description:
          'Stateless MCP prototype. The default host exposes no tools; a deployment must bind an authenticated Agent Identity and enabled Project policy before advertising capabilities.',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.researchMcp } },
        },
        responses: {
          '200': {
            description: 'JSON-RPC response',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/McpResponse' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/auth/invitations/accept': {
      post: {
        tags: ['authentication'],
        operationId: 'acceptInvitation',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.acceptInvitation } },
        },
        responses: {
          '201': {
            description: 'Invitation accepted',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/SessionEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/auth/session': {
      delete: {
        tags: ['authentication'],
        operationId: 'revokeSession',
        description:
          'Ends the session. With a body naming the Project and device key, that key can no longer renew.',
        security: bearerSecurity,
        requestBody: {
          required: false,
          content: { 'application/json': { schema: requestSchemas.revokeSession } },
        },
        responses: { '204': { description: 'Session revoked' }, ...errorResponses },
      },
    },
    '/auth/sessions/renew': {
      post: {
        tags: ['authentication'],
        operationId: 'renewSession',
        description:
          'Issues a new 12-hour session to a device that signed in with an invitation and sent a device key. The key lapses 30 days after its last use and stops working when the membership ends or the user is disabled.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.renewSession } },
        },
        responses: {
          '201': {
            description: 'Session renewed',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/SessionEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects': {
      get: {
        tags: ['projects'],
        operationId: 'listProjects',
        security: bearerSecurity,
        responses: {
          '200': {
            description: 'Projects visible to the session',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ProjectPage' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects/{projectId}/invitations': {
      post: {
        tags: ['authentication', 'projects'],
        operationId: 'createInvitation',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createInvitation } },
        },
        responses: {
          '201': {
            description: 'Invitation created; its secret is returned once',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/InvitationEnvelope' },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects/{projectId}/template': {
      get: {
        tags: ['projects'],
        operationId: 'getProjectTemplate',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Active Project metadata template',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProjectTemplateEnvelope' },
              },
            },
          },
          ...errorResponses,
        },
      },
      patch: {
        tags: ['projects'],
        operationId: 'updateProjectTemplate',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.updateProjectTemplate } },
        },
        responses: {
          '200': {
            description: 'Project metadata template updated',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ProjectTemplateEnvelope' },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/activities': {
      get: {
        tags: ['activities'],
        operationId: 'listActivities',
        security: bearerSecurity,
        parameters: [
          {
            name: 'projectId',
            in: 'query',
            required: true,
            schema: { type: 'string', pattern: stableIdPattern },
          },
        ],
        responses: {
          '200': {
            description: 'Activities in one Project',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ActivityPage' } },
            },
          },
          ...errorResponses,
        },
      },
      post: {
        tags: ['activities'],
        operationId: 'createActivity',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createActivity } },
        },
        responses: {
          '201': {
            description: 'Activity created',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ActivityEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/projects/{projectId}/audit-events': {
      get: {
        tags: ['audit', 'projects'],
        operationId: 'listAuditEvents',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Project audit events',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/AuditPage' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items': {
      get: {
        tags: ['items'],
        operationId: 'listItems',
        security: bearerSecurity,
        parameters: [
          {
            name: 'projectId',
            in: 'query',
            required: true,
            schema: { type: 'string', pattern: stableIdPattern },
          },
          { name: 'text', in: 'query', schema: { type: 'string' } },
          {
            name: 'status',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['draft', 'submitted', 'reviewed', 'published', 'archived'],
            },
          },
          {
            name: 'visibility',
            in: 'query',
            schema: {
              type: 'string',
              enum: ['private', 'project', 'link', 'public', 'restricted'],
            },
          },
          {
            name: 'ownerUserId',
            in: 'query',
            schema: { type: 'string', pattern: stableIdPattern },
          },
          { name: 'tag', in: 'query', schema: { type: 'string' } },
          { name: 'updatedFrom', in: 'query', schema: { type: 'string', format: 'date-time' } },
          { name: 'updatedTo', in: 'query', schema: { type: 'string', format: 'date-time' } },
          {
            name: 'bbox',
            in: 'query',
            description: 'west,south,east,north in WGS84',
            schema: { type: 'string' },
          },
          {
            name: 'locationRole',
            in: 'query',
            schema: {
              type: 'string',
              enum: [
                'capture',
                'listening',
                'activity_route',
                'representative',
                'publication',
                'source_described',
                'other',
              ],
            },
          },
          {
            name: 'cursor',
            in: 'query',
            schema: { type: 'string', pattern: stableIdPattern },
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          },
        ],
        responses: {
          '200': {
            description: 'Filtered Item page',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemPage' } },
            },
          },
          ...errorResponses,
        },
      },
      post: {
        tags: ['items'],
        operationId: 'createItem',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createItem } },
        },
        responses: {
          '201': {
            description: 'Item created',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}': {
      get: {
        tags: ['items'],
        operationId: 'getItem',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        responses: {
          '200': {
            description: 'Role-appropriate private Item or reduced projection',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/edit-recipes': {
      post: {
        tags: ['items', 'jobs'],
        operationId: 'saveEditRecipe',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createEditRecipe } },
        },
        responses: {
          '200': { description: 'Immutable Edit Recipe version saved' },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/edit-recipes/{recipeId}/render': {
      post: {
        tags: ['items', 'jobs'],
        operationId: 'renderEditRecipe',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/ItemId' },
          {
            name: 'recipeId',
            in: 'path',
            required: true,
            schema: { type: 'string', pattern: stableIdPattern },
          },
        ],
        responses: {
          '200': {
            description: 'Derivative render queued',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/JobEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/bulk-metadata': {
      post: {
        tags: ['items'],
        operationId: 'bulkUpdateItemMetadata',
        security: bearerSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.bulkUpdateItems } },
        },
        responses: {
          '200': {
            description: 'Metadata applied atomically to the selected Items',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemPage' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/public/items/{itemId}': {
      get: {
        tags: ['items'],
        operationId: 'getPublicItem',
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        responses: {
          '200': {
            description: 'Published privacy-reduced Item projection',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/PublicItemEnvelope' } },
            },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}': {
      get: {
        tags: ['public', 'projects'],
        operationId: 'getPublicProject',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Published Project and privacy-reduced Items',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PublicProjectPageEnvelope' },
              },
            },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}/items': {
      get: {
        tags: ['public', 'items'],
        operationId: 'listPublicProjectItems',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Published privacy-reduced Items in one Project',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/PublicItemPage' } },
            },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}/dataset.json': {
      get: {
        tags: ['public', 'exports'],
        operationId: 'getPublicProjectDataset',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Static JSON public dataset',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/PublicDataset' } },
            },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}/items.csv': {
      get: {
        tags: ['public', 'exports'],
        operationId: 'downloadPublicProjectCsv',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Publication-only Item CSV',
            content: { 'text/csv': { schema: { type: 'string' } } },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}/locations.geojson': {
      get: {
        tags: ['public', 'exports'],
        operationId: 'downloadPublicProjectGeoJson',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Publication-geometry GeoJSON',
            content: { 'application/geo+json': { schema: { type: 'object' } } },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/projects/{projectId}/dataset.zip': {
      get: {
        tags: ['public', 'exports'],
        operationId: 'downloadStaticPublicDataset',
        parameters: [{ $ref: '#/components/parameters/ProjectId' }],
        responses: {
          '200': {
            description: 'Checksummed static public dataset ZIP',
            content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/public/assets/{assetId}/content': {
      get: {
        tags: ['public', 'assets'],
        operationId: 'streamPublicAssetDerivative',
        parameters: [
          { $ref: '#/components/parameters/AssetId' },
          {
            name: 'Range',
            in: 'header',
            required: false,
            schema: { type: 'string' },
            description: 'One byte range, for example bytes=0-1023 or bytes=-1024.',
          },
          { name: 'If-Range', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'If-None-Match', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Explicitly allowed published audio derivative',
            content: { 'audio/*': { schema: { type: 'string', format: 'binary' } } },
          },
          '206': { description: 'Satisfiable single byte range with Content-Range.' },
          '304': { description: 'The ETag matches If-None-Match.' },
          '416': {
            description: 'Invalid or unsatisfiable byte range with Content-Range: bytes */size.',
          },
          '404': errorResponses['404'],
        },
      },
    },
    '/items/{itemId}/attachments': {
      post: {
        tags: ['attachments'],
        operationId: 'addAttachment',
        description:
          'Stores one image or PDF (at most 25 MiB) on the Item. The type is recognised from the bytes and must match mimeType. JPEG, PNG and WebP are stored without their EXIF, XMP and text metadata, so the stored checksum differs from the uploaded one when metadata was present. New attachments are project-visible unless visibility says otherwise.',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/ItemId' },
          ...Object.entries(requestSchemas.addAttachmentQuery.properties).map(([name, schema]) => ({
            name,
            in: 'query',
            required: (requestSchemas.addAttachmentQuery.required as readonly string[]).includes(
              name,
            ),
            schema,
          })),
        ],
        requestBody: {
          required: true,
          content: {
            'application/octet-stream': {
              schema: { type: 'string', contentMediaType: 'application/octet-stream' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Attachment stored and added to the Item',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          '413': { description: 'Attachment larger than 25 MiB' },
          '415': { description: 'Type not accepted' },
          '422': { description: 'Checksum or type verification failed' },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/attachments/{attachmentId}': {
      patch: {
        tags: ['attachments'],
        operationId: 'updateAttachment',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/ItemId' },
          { $ref: '#/components/parameters/AttachmentId' },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.updateAttachment } },
        },
        responses: {
          '200': {
            description: 'Attachment metadata updated',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
      delete: {
        tags: ['attachments'],
        operationId: 'removeAttachment',
        description: 'Removes the attachment from the Item; the stored object is kept.',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/ItemId' },
          { $ref: '#/components/parameters/AttachmentId' },
          {
            name: 'expectedRevision',
            in: 'query',
            required: true,
            schema: { type: 'integer', minimum: 1 },
          },
        ],
        responses: {
          '200': {
            description: 'Attachment removed',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/attachments/{attachmentId}/content': {
      get: {
        tags: ['attachments'],
        operationId: 'streamAttachment',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/AttachmentId' }],
        responses: {
          '200': {
            description: 'Permission-checked attachment bytes',
            content: {
              'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '304': { description: 'The ETag matches If-None-Match.' },
          ...errorResponses,
        },
      },
    },
    '/public/attachments/{attachmentId}/content': {
      get: {
        tags: ['public', 'attachments'],
        operationId: 'streamPublicAttachment',
        description:
          'Bytes of a public attachment on a published, public Item that allows publication.',
        parameters: [{ $ref: '#/components/parameters/AttachmentId' }],
        responses: {
          '200': {
            description: 'Public attachment bytes',
            content: {
              'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '304': { description: 'The ETag matches If-None-Match.' },
          '404': errorResponses['404'],
        },
      },
    },
    '/items/{itemId}/assets/uploads': {
      post: {
        tags: ['uploads'],
        operationId: 'createUpload',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.createUpload } },
        },
        responses: {
          '201': {
            description: 'Upload initialized',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/UploadEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/uploads/{uploadId}/parts': {
      post: {
        tags: ['uploads'],
        operationId: 'uploadPart',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/UploadId' },
          {
            name: 'partNumber',
            in: 'query',
            required: true,
            schema: { type: 'integer', minimum: 1, maximum: 10_000 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/octet-stream': {
              schema: { type: 'string', contentMediaType: 'application/octet-stream' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Upload part stored',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UploadPartEnvelope' },
              },
            },
          },
          '413': { description: 'Upload too large' },
          ...errorResponses,
        },
      },
    },
    '/uploads/{uploadId}/complete': {
      post: {
        tags: ['uploads'],
        operationId: 'completeUpload',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/UploadId' }],
        responses: {
          '200': {
            description: 'Verified original attached and jobs queued',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          '422': { description: 'Checksum, size, or media verification failed' },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/submit': {
      post: {
        tags: ['items'],
        operationId: 'submitItem',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.revision } },
        },
        responses: {
          '200': {
            description: 'Item submitted for review',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/reviews': {
      post: {
        tags: ['items'],
        operationId: 'reviewItem',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.reviewItem } },
        },
        responses: {
          '200': {
            description: 'Review recorded',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/publication': {
      post: {
        tags: ['items'],
        operationId: 'publishItem',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: requestSchemas.revision } },
        },
        responses: {
          '200': {
            description: 'Item published',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/items/{itemId}/export': {
      get: {
        tags: ['items'],
        operationId: 'exportItemSidecar',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/ItemId' }],
        responses: {
          '200': {
            description: 'Canonical private sidecar',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ItemSidecar' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/assets/{assetId}/content': {
      get: {
        tags: ['items'],
        operationId: 'streamOriginalAsset',
        security: bearerSecurity,
        parameters: [
          { $ref: '#/components/parameters/AssetId' },
          {
            name: 'Range',
            in: 'header',
            required: false,
            schema: { type: 'string' },
            description: 'One byte range, for example bytes=0-1023 or bytes=-1024.',
          },
          { name: 'If-Range', in: 'header', required: false, schema: { type: 'string' } },
          { name: 'If-None-Match', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Permission-checked original byte stream',
            content: {
              'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '206': { description: 'Satisfiable single byte range with Content-Range.' },
          '304': { description: 'The ETag matches If-None-Match.' },
          '416': {
            description: 'Invalid or unsatisfiable byte range with Content-Range: bytes */size.',
          },
          ...errorResponses,
        },
      },
    },
    '/jobs/{jobId}': {
      get: {
        tags: ['jobs'],
        operationId: 'getJob',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/JobId' }],
        responses: {
          '200': {
            description: 'Processing job',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/JobEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
    '/jobs/{jobId}/retry': {
      post: {
        tags: ['jobs'],
        operationId: 'retryJob',
        security: bearerSecurity,
        parameters: [{ $ref: '#/components/parameters/JobId' }],
        responses: {
          '200': {
            description: 'Failed processing job returned to the queue',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/JobEnvelope' } },
            },
          },
          ...errorResponses,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerSession: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque-session-token' },
    },
    parameters: {
      ProjectId: {
        name: 'projectId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
      ItemId: {
        name: 'itemId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
      UploadId: {
        name: 'uploadId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
      AssetId: {
        name: 'assetId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
      AttachmentId: {
        name: 'attachmentId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
      JobId: {
        name: 'jobId',
        in: 'path',
        required: true,
        schema: { type: 'string', pattern: stableIdPattern },
      },
    },
    schemas: componentSchemas,
  },
} as const
