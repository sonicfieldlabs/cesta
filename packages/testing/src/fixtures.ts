import {
  assertValidItem,
  assertValidProjectTemplate,
  createDefaultProjectTemplate,
  deriveItemKind,
  type Activity,
  type AudioAsset,
  type CaptureEvent,
  type Item,
  type ListeningRecord,
  type Location,
  type Project,
  type ProjectTemplate,
  type RightsRecord,
  type StableId,
  type UserProfile,
  type Workspace,
} from '@cesta/domain'

const id = (suffix: string) =>
  `urn:uuid:019c0000-0000-7000-8000-${suffix.padStart(12, '0')}` as StableId

export const seedIds = {
  workspace: id('1'),
  projectRivers: id('10'),
  projectMountains: id('11'),
  projectStudio: id('12'),
  templateRivers: id('13'),
  templateMountains: id('14'),
  templateStudio: id('15'),
  activityMarket: id('20'),
  activityPlaza: id('21'),
  activityCircle: id('22'),
  activityEvening: id('23'),
  activityRidge: id('24'),
  activityStudio: id('25'),
  actorAna: id('30'),
  actorLuis: id('31'),
  actorMara: id('32'),
  userAna: id('40'),
  userLuis: id('41'),
  userMara: id('42'),
  itemWater: id('100'),
  itemBells: id('101'),
  itemCeiba: id('102'),
  itemInsects: id('103'),
  itemRidge: id('104'),
  itemRoom: id('105'),
  itemRail: id('106'),
  itemCourtyard: id('107'),
} as const

const createdAt = '2026-08-01T14:00:00.000Z'

export const seedWorkspace: Workspace = {
  id: seedIds.workspace,
  name: { en: 'Prototype workspace', es: 'Espacio de prototipo' },
  defaultLanguage: 'en',
  createdAt,
  updatedAt: '2026-08-09T18:00:00.000Z',
}

export const seedProjects: Project[] = [
  {
    id: seedIds.projectRivers,
    workspaceId: seedIds.workspace,
    slug: 'rios-y-comunidades',
    title: { en: 'Rivers and communities', es: 'Ríos y comunidades' },
    description: {
      en: 'Situated sound and listening records from four Antioquia municipalities.',
      es: 'Registros situados de sonido y escucha en cuatro municipios de Antioquia.',
    },
    status: 'active',
    defaultLanguage: 'es',
    defaultVisibility: 'project',
    defaultLocationPrivacy: 'blurred',
    createdByUserId: seedIds.userAna,
    revision: 2,
    createdAt,
    updatedAt: '2026-08-09T18:00:00.000Z',
  },
  {
    id: seedIds.projectMountains,
    workspaceId: seedIds.workspace,
    slug: 'personal-mountain-recordings',
    title: { en: 'Personal mountain recordings', es: 'Grabaciones personales de montaña' },
    description: {
      en: 'A private field diary of paths, wind, water, and distance.',
      es: 'Un diario de campo privado de caminos, viento, agua y distancia.',
    },
    status: 'active',
    defaultLanguage: 'en',
    defaultVisibility: 'private',
    defaultLocationPrivacy: 'exact',
    createdByUserId: seedIds.userLuis,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-07T16:00:00.000Z',
  },
  {
    id: seedIds.projectStudio,
    workspaceId: seedIds.workspace,
    slug: 'studio-listening-diary',
    title: { en: 'Studio listening diary', es: 'Diario de escucha de estudio' },
    status: 'active',
    defaultLanguage: 'en',
    defaultVisibility: 'private',
    defaultLocationPrivacy: 'hidden',
    createdByUserId: seedIds.userMara,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-08T21:00:00.000Z',
  },
]

function fixtureTemplate(
  project: Project,
  templateId: StableId,
  options: { requireActivity?: boolean; requireMunicipality?: boolean } = {},
): ProjectTemplate {
  const template = createDefaultProjectTemplate(
    project.id,
    project.createdByUserId,
    new Date(createdAt),
  )
  return assertValidProjectTemplate({
    ...template,
    id: templateId,
    name: {
      en: `${project.title.en ?? project.slug} record`,
      es: `Registro de ${project.title.es ?? project.slug}`,
    },
    fields: template.fields.map((field) => {
      if (field.key === 'activityId' && options.requireActivity) {
        return { ...field, requirement: 'submission' as const }
      }
      if (field.key === 'municipality' && options.requireMunicipality) {
        return { ...field, requirement: 'submission' as const }
      }
      return field
    }),
    defaultLocationPrivacy: project.defaultLocationPrivacy,
    revision: project.revision,
    updatedAt: project.updatedAt,
  })
}

export const seedProjectTemplates: ProjectTemplate[] = [
  fixtureTemplate(seedProjects[0]!, seedIds.templateRivers, {
    requireActivity: true,
    requireMunicipality: true,
  }),
  fixtureTemplate(seedProjects[1]!, seedIds.templateMountains),
  fixtureTemplate(seedProjects[2]!, seedIds.templateStudio),
]

const defaultRights: RightsRecord = {
  license: 'all-rights-reserved',
  consentStatus: 'pending',
  sensitivity: 'normal',
  publicationAllowed: false,
  machineProcessingAllowed: false,
  publicLocationPolicy: 'blurred',
}

export const seedActivities: Activity[] = [
  {
    id: seedIds.activityMarket,
    projectId: seedIds.projectRivers,
    title: { en: 'Market walk 01', es: 'Caminata de mercado 01' },
    startsAt: '2026-08-09T14:00:00.000Z',
    endsAt: '2026-08-09T17:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'Jericó, Antioquia',
    municipality: 'Jericó',
    defaultTags: ['market', 'water', 'walk'],
    defaultVisibility: 'project',
    defaultRights,
    createdByUserId: seedIds.userAna,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-09T13:00:00.000Z',
  },
  {
    id: seedIds.activityPlaza,
    projectId: seedIds.projectRivers,
    title: { en: 'Plaza study', es: 'Estudio de la plaza' },
    startsAt: '2026-08-07T12:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'Girardota, Antioquia',
    municipality: 'Girardota',
    defaultTags: ['bells', 'plaza'],
    defaultVisibility: 'project',
    defaultRights,
    createdByUserId: seedIds.userLuis,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-07T18:00:00.000Z',
  },
  {
    id: seedIds.activityCircle,
    projectId: seedIds.projectRivers,
    title: { en: 'Listening circle', es: 'Círculo de escucha' },
    startsAt: '2026-08-05T20:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'Caldas, Antioquia',
    municipality: 'Caldas',
    defaultTags: ['rain', 'canopy'],
    defaultVisibility: 'project',
    defaultRights,
    createdByUserId: seedIds.userMara,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-05T22:00:00.000Z',
  },
  {
    id: seedIds.activityEvening,
    projectId: seedIds.projectRivers,
    title: { en: 'Evening route', es: 'Ruta de la tarde' },
    startsAt: '2026-08-02T22:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'La Estrella, Antioquia',
    municipality: 'La Estrella',
    defaultTags: ['insects', 'road'],
    defaultVisibility: 'project',
    defaultRights,
    createdByUserId: seedIds.userAna,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-03T01:00:00.000Z',
  },
  {
    id: seedIds.activityRidge,
    projectId: seedIds.projectMountains,
    title: { en: 'Ridge path', es: 'Sendero de la cresta' },
    startsAt: '2026-08-01T11:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'Suroeste antioqueño',
    defaultTags: ['wind', 'ridge'],
    defaultVisibility: 'private',
    defaultRights: { ...defaultRights, publicLocationPolicy: 'hidden' },
    createdByUserId: seedIds.userLuis,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
  },
  {
    id: seedIds.activityStudio,
    projectId: seedIds.projectStudio,
    title: { en: 'Night session', es: 'Sesión nocturna' },
    startsAt: '2026-08-08T23:00:00.000Z',
    timeZone: 'America/Bogota',
    placeLabel: 'Studio A',
    defaultTags: ['studio', 'room tone'],
    defaultVisibility: 'private',
    defaultRights: { ...defaultRights, consentStatus: 'not_required' },
    createdByUserId: seedIds.userMara,
    revision: 1,
    createdAt,
    updatedAt: '2026-08-09T01:00:00.000Z',
  },
]

export const seedUsers: UserProfile[] = [
  {
    id: seedIds.userAna,
    workspaceId: seedIds.workspace,
    actorId: seedIds.actorAna,
    displayName: 'Ana Torres',
    locale: 'es',
    status: 'active',
    createdAt,
    updatedAt: createdAt,
  },
  {
    id: seedIds.userLuis,
    workspaceId: seedIds.workspace,
    actorId: seedIds.actorLuis,
    displayName: 'Luis Mejía',
    locale: 'es',
    status: 'active',
    createdAt,
    updatedAt: createdAt,
  },
  {
    id: seedIds.userMara,
    workspaceId: seedIds.workspace,
    actorId: seedIds.actorMara,
    displayName: 'Mara Vélez',
    locale: 'en',
    status: 'active',
    createdAt,
    updatedAt: createdAt,
  },
]

function sha(character: string) {
  return character.repeat(64)
}

function audio(
  itemId: StableId,
  assetSuffix: string,
  filename: string,
  durationMs: number,
  hashCharacter: string,
): AudioAsset {
  return {
    id: id(assetSuffix),
    itemId,
    role: 'original',
    originalFilename: filename,
    storageUri: `fixture://originals/${filename}`,
    mimeType: 'audio/wav',
    container: 'wav',
    codec: 'pcm_s24le',
    fileSizeBytes: Math.max(96_000, Math.round(durationMs * 11.52)),
    sha256: sha(hashCharacter),
    durationMs,
    sampleRateHz: 96_000,
    bitDepth: 24,
    channels: 2,
    channelLayout: 'stereo',
    embeddedCreatedAt: {
      local: '2026-08-09T09:14:31',
      timeZone: 'America/Bogota',
      utc: '2026-08-09T14:14:31.000Z',
      source: 'embedded_bwf',
      confirmed: true,
      raw: '2026-08-09 / 09:14:31',
    },
    embeddedMetadata: { originator: 'Cesta synthetic fixture' },
    rawExtraction: { fixture: true, extraction: 'representative metadata only' },
    extractorName: 'fixture-generator',
    extractorVersion: '0.1.0',
    ingestStatus: 'ready',
    createdAt: '2026-08-09T14:20:00.000Z',
  }
}

function captureEvent(
  itemId: StableId,
  eventSuffix: string,
  assetId: StableId,
  locationId: StableId,
  recordistIdentityId: StableId,
  startedAt: string,
): CaptureEvent {
  return {
    id: id(eventSuffix),
    itemId,
    assetId,
    startedAt: {
      utc: startedAt,
      source: 'user',
      confirmed: true,
    },
    locationId,
    recordistIdentityIds: [recordistIdentityId],
    equipment: {},
    customFields: {},
    createdAt: startedAt,
    updatedAt: startedAt,
    revision: 1,
  }
}

function location(
  locationSuffix: string,
  role: Location['role'],
  label: string,
  coordinates: [number, number],
): Location {
  return {
    id: id(locationSuffix),
    role,
    geometry: { type: 'Point', coordinates },
    publicGeometry: {
      type: 'Point',
      coordinates: [Number(coordinates[0].toFixed(3)), Number(coordinates[1].toFixed(3))],
    },
    bbox: [coordinates[0], coordinates[1], coordinates[0], coordinates[1]],
    label,
    accuracyM: 14,
    source: 'manual',
    privacy: 'blurred',
    municipality: label.split(',')[0],
    administrativeArea: 'Antioquia',
    countryCode: 'CO',
    createdAt: '2026-08-09T14:20:00.000Z',
    updatedAt: '2026-08-09T18:00:00.000Z',
  }
}

function listening(
  itemId: StableId,
  recordSuffix: string,
  authorIdentityId: StableId,
  body: string,
  date: string,
  options: {
    assetId?: StableId
    locationId?: StableId
    heard?: string
    inferred?: string
    annotation?: { assetId: StableId; startMs: number; endMs: number; body: string }
  } = {},
): ListeningRecord {
  const recordId = id(recordSuffix)
  const statements = [
    ...(options.heard
      ? [
          {
            id: id(`${recordSuffix}1`),
            category: 'heard' as const,
            body: options.heard,
          },
        ]
      : []),
    ...(options.inferred
      ? [
          {
            id: id(`${recordSuffix}2`),
            category: 'inferred' as const,
            body: options.inferred,
          },
        ]
      : []),
  ]

  return {
    id: recordId,
    itemId,
    target: options.assetId ? { type: 'asset', assetId: options.assetId } : { type: 'item' },
    authorIdentityId,
    actorKind: 'human',
    body,
    language: 'en',
    listenedAt: {
      local: date.replace('Z', ''),
      timeZone: 'America/Bogota',
      utc: date,
      source: 'user',
      confirmed: true,
    },
    ...(options.locationId ? { locationId: options.locationId } : {}),
    method: 'in_situ',
    visibility: 'project',
    epistemicSummary: statements.map((statement) => statement.category),
    statements,
    annotations: options.annotation
      ? [
          {
            id: id(`${recordSuffix}9`),
            listeningRecordId: recordId,
            targetAssetId: options.annotation.assetId,
            startMs: options.annotation.startMs,
            endMs: options.annotation.endMs,
            body: options.annotation.body,
            motivation: 'describing',
            epistemicStatus: 'heard',
            tags: ['metallic impact'],
            createdAt: date,
            updatedAt: date,
          },
        ]
      : [],
    customFields: {},
    createdAt: date,
    updatedAt: date,
    revision: 1,
  }
}

function item(input: {
  id: StableId
  projectId: StableId
  activityId?: StableId
  ownerUserId: StableId
  title: string
  summary: string
  status: Item['status']
  visibility?: Item['visibility']
  tags: string[]
  audioAssets: AudioAsset[]
  captureEvents: CaptureEvent[]
  listeningRecords: ListeningRecord[]
  locations: Location[]
  updatedAt: string
  rights?: RightsRecord
}): Item {
  const aggregate: Item = {
    id: input.id,
    workspaceId: seedIds.workspace,
    projectId: input.projectId,
    ...(input.activityId ? { activityId: input.activityId } : {}),
    ownerUserId: input.ownerUserId,
    createdByUserId: input.ownerUserId,
    title: input.title,
    summary: input.summary,
    status: input.status,
    visibility: input.visibility ?? 'project',
    language: 'en',
    tags: input.tags,
    customFields: {},
    provenance: {
      '/title': {
        source: 'user',
        actorId: input.ownerUserId,
        updatedAt: input.updatedAt,
      },
      '/activityId': {
        source: 'inherited',
        ...(input.activityId ? { inheritedFromId: input.activityId } : {}),
        updatedAt: input.updatedAt,
      },
    },
    contributors: [
      {
        actorId:
          seedUsers.find((user) => user.id === input.ownerUserId)?.actorId ?? seedIds.actorAna,
        userId: input.ownerUserId,
        roles: input.audioAssets.length > 0 ? ['recordist'] : ['listener'],
      },
    ],
    audioAssets: input.audioAssets,
    captureEvents: input.captureEvents,
    listeningRecords: input.listeningRecords,
    locations: input.locations,
    rights: input.rights ?? defaultRights,
    createdAt: input.updatedAt,
    updatedAt: input.updatedAt,
    revision: 4,
  }
  aggregate.derivedKind = deriveItemKind(aggregate)
  return assertValidItem(aggregate)
}

const waterCapture: Location = {
  ...location('400', 'capture', 'Jericó, Antioquia', [-75.7861, 5.7934]),
  publicGeometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-75.798, 5.783],
        [-75.774, 5.783],
        [-75.77, 5.797],
        [-75.79, 5.806],
        [-75.798, 5.783],
      ],
    ],
  },
  privacy: 'area_only',
}
const waterListening = location('401', 'listening', 'Jericó, Antioquia', [-75.7857, 5.7932])
const waterAsset = audio(seedIds.itemWater, '200', 'ZOOM0007.WAV', 82_431, 'a')
const waterEvent = captureEvent(
  seedIds.itemWater,
  '500',
  waterAsset.id,
  waterCapture.id,
  seedIds.userAna,
  '2026-08-09T14:14:31.000Z',
)
const waterListeningAna = listening(
  seedIds.itemWater,
  '300',
  seedIds.userAna,
  'Water masks a distant motor while market voices enter intermittently.',
  '2026-08-09T15:13:00.000Z',
  {
    assetId: waterAsset.id,
    locationId: waterListening.id,
    heard: 'A metallic impact repeats behind the water.',
    inferred: 'The motor seems to pass behind the market.',
    annotation: {
      assetId: waterAsset.id,
      startMs: 15_100,
      endMs: 23_200,
      body: 'A metallic impact repeats behind the water.',
    },
  },
)
const waterListeningLuis = listening(
  seedIds.itemWater,
  '301',
  seedIds.userLuis,
  'The voices feel closer than the traffic during a second listening.',
  '2026-08-10T14:00:00.000Z',
  { assetId: waterAsset.id, locationId: waterListening.id },
)

const bellLocation = location('402', 'capture', 'Girardota, Antioquia', [-75.447, 6.377])
const bellAsset = audio(seedIds.itemBells, '201', 'GIRARDOTA_BELLS.WAV', 64_220, 'b')
const bellEvent = captureEvent(
  seedIds.itemBells,
  '501',
  bellAsset.id,
  bellLocation.id,
  seedIds.userLuis,
  '2026-08-07T14:08:00.000Z',
)

const ceibaLocation = location('403', 'listening', 'Caldas, Antioquia', [-75.638, 6.09])
const ceibaListening = listening(
  seedIds.itemCeiba,
  '302',
  seedIds.userMara,
  'Rain leaves a fine crackle in the canopy. The road is present, but softened.',
  '2026-08-05T21:42:00.000Z',
  { locationId: ceibaLocation.id, heard: 'Fine rain above a softened road.' },
)

const insectLocation = location('404', 'capture', 'La Estrella, Antioquia', [-75.646, 6.157])
const insectListeningLocation = location(
  '408',
  'listening',
  'La Estrella, Antioquia',
  [-75.6457, 6.1568],
)
const insectRouteLocation: Location = {
  ...location('410', 'activity_route', 'La Estrella evening route', [-75.653, 6.151]),
  geometry: {
    type: 'LineString',
    coordinates: [
      [-75.653, 6.151],
      [-75.649, 6.154],
      [-75.646, 6.157],
      [-75.642, 6.161],
    ],
  },
  publicGeometry: {
    type: 'LineString',
    coordinates: [
      [-75.653, 6.151],
      [-75.649, 6.154],
      [-75.646, 6.157],
      [-75.642, 6.161],
    ],
  },
  bbox: [-75.653, 6.151, -75.642, 6.161],
}
const insectAsset = audio(seedIds.itemInsects, '202', 'LA_ESTRELLA_014.WAV', 95_800, 'c')
const insectEvent = captureEvent(
  seedIds.itemInsects,
  '502',
  insectAsset.id,
  insectLocation.id,
  seedIds.userAna,
  '2026-08-02T22:58:00.000Z',
)
const insectListening = listening(
  seedIds.itemInsects,
  '303',
  seedIds.userAna,
  'The insect pulse changes as the route approaches the road.',
  '2026-08-02T23:12:00.000Z',
  { assetId: insectAsset.id, locationId: insectListeningLocation.id },
)

const ridgeLocation = location('405', 'capture', 'Suroeste antioqueño', [-75.77, 5.91])
const ridgeAsset = audio(seedIds.itemRidge, '203', 'RIDGE_WIND_003.WAV', 132_400, 'd')
const ridgeEvent = captureEvent(
  seedIds.itemRidge,
  '503',
  ridgeAsset.id,
  ridgeLocation.id,
  seedIds.userLuis,
  '2026-08-01T12:48:00.000Z',
)

const roomListening = listening(
  seedIds.itemRoom,
  '304',
  seedIds.userMara,
  'The ventilation remains after the rehearsal, with one intermittent electrical tick.',
  '2026-08-08T23:40:00.000Z',
  { heard: 'Ventilation and an intermittent electrical tick.' },
)

const railLocation = location('406', 'capture', 'Girardota, Antioquia', [-75.449, 6.376])
const railAsset = audio(seedIds.itemRail, '204', 'RAIL_CROSSING_02.WAV', 47_100, 'e')
const railEvent = captureEvent(
  seedIds.itemRail,
  '504',
  railAsset.id,
  railLocation.id,
  seedIds.userLuis,
  '2026-08-07T16:18:00.000Z',
)

const courtyardCaptureLocation = location('409', 'capture', 'Jericó, Antioquia', [-75.7852, 5.7942])
const courtyardLocation = location('407', 'listening', 'Jericó, Antioquia', [-75.785, 5.794])
const courtyardAsset = audio(seedIds.itemCourtyard, '205', 'COURTYARD_008.WAV', 73_020, 'f')
const courtyardEvent = captureEvent(
  seedIds.itemCourtyard,
  '505',
  courtyardAsset.id,
  courtyardCaptureLocation.id,
  seedIds.userLuis,
  '2026-08-06T19:10:00.000Z',
)
const courtyardListening = listening(
  seedIds.itemCourtyard,
  '305',
  seedIds.userLuis,
  'Several conversations overlap without one voice becoming the center.',
  '2026-08-06T19:22:00.000Z',
  { assetId: courtyardAsset.id, locationId: courtyardLocation.id },
)

export const seedItems: Item[] = [
  item({
    id: seedIds.itemWater,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityMarket,
    ownerUserId: seedIds.userAna,
    title: 'Water channel beside the market',
    summary: 'A short recording and two listening records made during the walk.',
    status: 'reviewed',
    tags: ['water', 'market', 'motor', 'voices'],
    audioAssets: [waterAsset],
    captureEvents: [waterEvent],
    listeningRecords: [waterListeningAna, waterListeningLuis],
    locations: [waterCapture, waterListening],
    updatedAt: '2026-08-09T18:00:00.000Z',
    rights: { ...defaultRights, consentStatus: 'pending' },
  }),
  item({
    id: seedIds.itemBells,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityPlaza,
    ownerUserId: seedIds.userLuis,
    title: 'Morning bells from the plaza',
    summary: 'A recording made before the plaza became crowded.',
    status: 'submitted',
    tags: ['bells', 'plaza', 'morning'],
    audioAssets: [bellAsset],
    captureEvents: [bellEvent],
    listeningRecords: [],
    locations: [bellLocation],
    updatedAt: '2026-08-07T15:10:00.000Z',
  }),
  item({
    id: seedIds.itemCeiba,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityCircle,
    ownerUserId: seedIds.userMara,
    title: 'Under the ceiba after rain',
    summary: 'A listening-only Item created during a quiet interval.',
    status: 'draft',
    tags: ['rain', 'canopy', 'road'],
    audioAssets: [],
    captureEvents: [],
    listeningRecords: [ceibaListening],
    locations: [ceibaLocation],
    updatedAt: '2026-08-05T21:42:00.000Z',
  }),
  item({
    id: seedIds.itemInsects,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityEvening,
    ownerUserId: seedIds.userAna,
    title: 'Roadside insects at dusk',
    summary: 'A moving record along the evening route.',
    status: 'reviewed',
    tags: ['insects', 'road', 'dusk'],
    audioAssets: [insectAsset],
    captureEvents: [insectEvent],
    listeningRecords: [insectListening],
    locations: [insectLocation, insectListeningLocation, insectRouteLocation],
    updatedAt: '2026-08-02T23:20:00.000Z',
  }),
  item({
    id: seedIds.itemRidge,
    projectId: seedIds.projectMountains,
    activityId: seedIds.activityRidge,
    ownerUserId: seedIds.userLuis,
    title: 'Wind crossing the upper ridge',
    summary: 'A private recording with an exact archival location.',
    status: 'draft',
    visibility: 'private',
    tags: ['wind', 'ridge', 'walking'],
    audioAssets: [ridgeAsset],
    captureEvents: [ridgeEvent],
    listeningRecords: [],
    locations: [{ ...ridgeLocation, privacy: 'hidden', publicGeometry: undefined }],
    updatedAt: '2026-08-01T13:05:00.000Z',
    rights: { ...defaultRights, publicLocationPolicy: 'hidden' },
  }),
  item({
    id: seedIds.itemRoom,
    projectId: seedIds.projectStudio,
    activityId: seedIds.activityStudio,
    ownerUserId: seedIds.userMara,
    title: 'Room tone after rehearsal',
    summary: 'A listening note without an attached recording.',
    status: 'submitted',
    visibility: 'private',
    tags: ['studio', 'ventilation', 'electricity'],
    audioAssets: [],
    captureEvents: [],
    listeningRecords: [roomListening],
    locations: [],
    updatedAt: '2026-08-08T23:40:00.000Z',
    rights: { ...defaultRights, consentStatus: 'not_required', publicLocationPolicy: 'hidden' },
  }),
  item({
    id: seedIds.itemRail,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityPlaza,
    ownerUserId: seedIds.userLuis,
    title: 'Railway crossing before noon',
    summary: 'One recording awaiting listening and rights review.',
    status: 'draft',
    tags: ['railway', 'crossing', 'warning bell'],
    audioAssets: [railAsset],
    captureEvents: [railEvent],
    listeningRecords: [],
    locations: [railLocation],
    updatedAt: '2026-08-07T16:30:00.000Z',
  }),
  item({
    id: seedIds.itemCourtyard,
    projectId: seedIds.projectRivers,
    activityId: seedIds.activityMarket,
    ownerUserId: seedIds.userLuis,
    title: 'Courtyard voices in passing',
    summary: 'Overlapping voices documented without selecting a dominant speaker.',
    status: 'submitted',
    tags: ['voices', 'courtyard', 'movement'],
    audioAssets: [courtyardAsset],
    captureEvents: [courtyardEvent],
    listeningRecords: [courtyardListening],
    locations: [courtyardCaptureLocation, courtyardLocation],
    updatedAt: '2026-08-06T19:30:00.000Z',
  }),
]

export function cloneSeedItems(): Item[] {
  return structuredClone(seedItems)
}

/** Only this seeded original has bundled playback media in browser builds. */
export function demoMediaSources(item: Item, asset: Item['audioAssets'][number]) {
  if (
    item.id !== seedIds.itemWater ||
    asset.id !== waterAsset.id ||
    asset.storageUri !== waterAsset.storageUri
  )
    return {}
  return {
    audioUrl: '/demo/water-channel-demo.ogg',
    waveformUrl: '/demo/water-channel-waveform.png',
    spectrogramUrl: '/demo/water-channel-spectrogram.png',
  }
}
