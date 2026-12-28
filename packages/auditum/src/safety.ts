/**
 * Portable public-field sanitization, resolver validation, and strict allowlist
 * partitioning for Auditum Record and Tier 2 collection exports.
 */

const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|auth(?:orization)?|bearer|cookie|credential|private[_-]?key|client[_-]?secret|session[_-]?id|signing[_-]?key|webhook|jwt|dsn|connection[_-]?string)/iu

const LOCATION_KEY_RE =
  /(?:^|[_-])(?:gps|lat|lon|lng|latitude|longitude|coords?|coordinates?|geolocation|address|street|home)(?:$|[_-])/iu

const SECRET_ASSIGNMENT_RE =
  /\b(?:api[_-]?key|apikey|access[_-]?key|access[_-]?token|id[_-]?token|refresh[_-]?token|secret|token|password|passwd|pwd|authorization|client[_-]?secret|private[_-]?key|signing[_-]?key|session[_-]?id|sig|signature|hmac|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential)\s*[:=]\s*["']?[^\s"',;}{)&]+/giu

const AUTH_HEADER_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/giu

const KNOWN_KEY_TOKEN_RE =
  /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|AIza|AKIA)[_-]?[A-Za-z0-9_-]{8,}\b/gu

const SECRET_QUERY_PARAM_RE =
  /[?&](?:api[_-]?key|apikey|access[_-]?key|access[_-]?token|id[_-]?token|refresh[_-]?token|oauth[_-]?(?:token|signature)|token|secret|client[_-]?secret|private[_-]?key|signing[_-]?key|password|passwd|pwd|auth(?:orization)?|bearer|key|sig|signature|hmac|jwt|session(?:[_-]?id)?|credential(?:s)?|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|awsaccesskeyid|googleaccessid)=/iu

const SECRET_QUERY_PAIR_RE =
  /[?&](?:api[_-]?key|apikey|access[_-]?key|access[_-]?token|id[_-]?token|refresh[_-]?token|oauth[_-]?(?:token|signature)|token|secret|client[_-]?secret|private[_-]?key|signing[_-]?key|password|passwd|pwd|auth(?:orization)?|bearer|key|sig|signature|hmac|jwt|session(?:[_-]?id)?|credential(?:s)?|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|awsaccesskeyid|googleaccessid)=[^\s"'<>)\]}&]+/giu

const URL_USERINFO_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@"'<>]+@[^\s"'<>)\]}]+/giu

const BARE_USERINFO_RE =
  /(?:^|(?<=[\s"'([{:;,]))[^\s:@"'<>]{1,64}:[^\s@"'<>]{1,128}@[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s"'<>)\]}]*)?/giu

const DMS_COORD_RE = /\b\d{1,3}\s*°\s*\d{1,2}\s*['′]\s*(?:\d{1,2}(?:\.\d+)?\s*["″]\s*)?[NSEW]\b/giu

const HEMISPHERE_COORD_PAIR_RE =
  /(?<![0-9.])([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*[NS]\b[\s,;/]+([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*[EW]\b/giu

const PREFIX_HEMISPHERE_COORD_PAIR_RE =
  /\b[NS]\s*\d{1,2}(?:\.\d+)?\s*°?[\s,;/]+[EW]\s*\d{1,3}(?:\.\d+)?\s*°?(?![0-9.])/giu

const LABELED_COORD_RE = /\b(?:lat(?:itude)?|lon(?:gitude)?|lng)\s*[:=]\s*[+-]?\d{1,3}(?:\.\d+)?/giu

const GEO_URI_COORD_RE =
  /\bgeo:\s*[+-]?\d{1,2}(?:\.\d+)?\s*,\s*[+-]?\d{1,3}(?:\.\d+)?(?:,\s*[+-]?\d+(?:\.\d+)?)?/giu

const LABELED_PAIR_COORD_RE =
  /\b(?:gps|coords?|coordinates?)\s*[:=]\s*[+-]?\d{1,3}(?:\.\d+)?[\s,;/]+[+-]?\d{1,3}(?:\.\d+)?/giu

const DECIMAL_COORD_PAIR_RE =
  /(?<![0-9.a-zA-Z])([+-]?\d{1,3}\.\d{3,})(?!\.\d)(?!\s*(?:k?Hz|dB(?:FS|TP)?|ms|LUFS|s|m|cm|mm|%)\b)\s*(?:[,;/]|\s+)\s*([+-]?\d{1,3}\.\d{3,})(?!\.\d)(?!\s*(?:k?Hz|dB(?:FS|TP)?|ms|LUFS|s|m|cm|mm|%)\b)/giu

const COMMA_DECIMAL_COORD_PAIR_RE =
  /(?<![0-9.a-zA-Z])([+-]?\d{1,3}\.\d{2,})(?!\.\d)(?!\s*(?:k?Hz|dB(?:FS|TP)?|ms|LUFS|s|m|cm|mm|%)\b)\s*[,;]\s*([+-]?\d{1,3}\.\d{2,})(?!\.\d)(?!\s*(?:k?Hz|dB(?:FS|TP)?|ms|LUFS|s|m|cm|mm|%)\b)/giu

const TOKEN_RE = /[^\s\p{Cc}\ufeff]+/gu
const FILE_URI_TOKEN_RE = /\bfile:[^\s"'<>)\]}]+/giu
const SCHEME_URI_RE = /(?<![a-z0-9_])(?:[a-z][a-z0-9+.-]*:\/\/|cas:)[^\s\p{Cc}\ufeff"'<>)\]}]+/giu
const WINDOWS_PATH_RE = /(?:^|(?<=[\s"'([{:]))[a-z]:[\\/][^\s"'<>)\]}]+/giu
const UNC_PATH_RE = /\\\\[^\s"'<>)\]}]+/gu
const HOME_PATH_RE = /(?:^|(?<=[\s"'([{:]))~[^\s"'<>()[\]{}/:]*\/[^\s"'<>)\]}]*/gu
const RELATIVE_DOT_PATH_RE =
  /(?:^|(?<=[\s"'([{:]))(?:\.\.?\/[^\s"'<>)\]}]*|[^\s"'<>()[\]{}]*\/\.\.(?:\/[^\s"'<>)\]}]*)?)/gu
const UNIX_ABS_PATH_RE = /(?:^|(?<=[\s"'([{:]))\/[A-Za-z0-9._~%+-][^\s"'<>)\]}]*/gu
const LOCAL_RESIDUAL_RE =
  /\\|(?:^|\/)\.\.(?:\/|$)|(?:^|[^a-z0-9_/])(?:~[^\s"'<>()[\]{}/:]*\/|\.\.?\/|file:)|(?:^|[^a-z0-9_/+.-])[a-z]:[^\s"'<>:]|(?:^|[^a-z0-9_:/])\/|:\/(?!\/)/iu

const SAFE_RELATIVE_PATH_RE =
  /^(?![A-Za-z]:)(?!(?:[\s\S]*\/)?\.{1,2}(?:\/|$))[^/\\\p{Cc}]+(?:\/[^/\\\p{Cc}]+)*$/u

const PUBLIC_EQUIPMENT_STRING_KEYS = new Set([
  'recorder',
  'microphones',
  'micLabel',
  'software',
  'windscreen',
  'mount',
  'capsule',
  'preamp',
])

const PUBLIC_EQUIPMENT_NUMBER_KEYS = new Set([
  'splOffsetDb',
  'gainDb',
  'sampleRateHz',
  'bitDepth',
  'channels',
])

const PUBLIC_LEVEL_STATS_KEYS = new Set([
  'peakDbfs',
  'rmsDbfs',
  'clippedSamples',
  'lufs',
  'truePeakDbtp',
])

const PUBLIC_AGENT_PARAM_KEYS = new Set([
  'windowMs',
  'hopMs',
  'sampleRateHz',
  'minConfidence',
  'sensitivity',
  'threshold',
  'topK',
  'temperature',
  'maxTokens',
  'seed',
  'channels',
  'frameSize',
  'fftSize',
  'overlap',
  'bandHz',
  'modelRevision',
  'language',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeAsciiPct(value: string): string {
  return value.replace(/%([0-9a-f]{2})/giu, (match, hex: string) => {
    const code = Number.parseInt(hex, 16)
    return code < 128 ? String.fromCharCode(code) : match
  })
}

/**
 * Validate that a URI is either a content-addressed `cas:sha256:<hex>` locator or
 * a public HTTPS URL without userinfo, private/loopback hosts, or secret query parameters.
 */
export function isSafePublicResolverUri(uri: string, expectedDigest?: string): boolean {
  if (expectedDigest && uri === `cas:sha256:${expectedDigest}`) return true
  if (!expectedDigest && /^cas:sha256:[0-9a-f]{64}$/u.test(uri)) return true

  const match =
    /^https:\/\/(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+)(?::([0-9]+))?(?:[/?](?:[a-zA-Z0-9._~:/?@!$&'()*+,;=-]|%[a-fA-F0-9]{2})*)?$/u.exec(
      uri,
    )
  if (!match) return false
  if (match[2] !== undefined) {
    const port = Number(match[2])
    if (!(port >= 1 && port <= 65535)) return false
  }
  if (
    uri.includes('@') &&
    uri.indexOf('@') < (uri.indexOf('/', 8) === -1 ? uri.length : uri.indexOf('/', 8))
  ) {
    return false
  }
  const decoded = decodeAsciiPct(uri)
  if (
    /\bfile:/iu.test(uri) ||
    /\bfile:/iu.test(decoded) ||
    uri.includes('\\') ||
    decoded.includes('\\') ||
    uri.slice(8).includes('://') ||
    decoded.slice(8).includes('://') ||
    SECRET_QUERY_PARAM_RE.test(uri) ||
    SECRET_QUERY_PARAM_RE.test(decoded)
  ) {
    return false
  }

  const host = match[1]!.toLowerCase()
  if (host.startsWith('[')) {
    let normalized: string
    try {
      normalized = new URL(uri).hostname.slice(1, -1)
    } catch {
      return false
    }
    const [first = 0, second = 0] = normalized
      .split(':', 2)
      .map((part) => Number.parseInt(part || '0', 16))
    return (
      first >= 0x2000 &&
      first < 0x4000 &&
      first !== 0x2002 &&
      !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) &&
      !(first === 0x3fff && second < 0x1000)
    )
  }

  const parts = host.split('.')
  if (
    parts.length === 4 &&
    parts.every((segment) => /^(?:0|[1-9][0-9]{0,2})$/u.test(segment) && Number(segment) <= 255)
  ) {
    const [a, b, c] = parts.map(Number) as [number, number, number, number]
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))) ||
      (a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    )
  }

  return (
    parts.length >= 2 &&
    !/^(?:[0-9]+|0x[0-9a-f]+)$/u.test(parts[parts.length - 1]!) &&
    !/(?:^|\.)(?:localhost|local|localdomain|internal|lan|home\.arpa)$/u.test(host) &&
    parts.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
  )
}

export function isSafeRelativePath(path: string): boolean {
  return path.length > 0 && path.length <= 1024 && SAFE_RELATIVE_PATH_RE.test(path)
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key)
}

export function isLocationKey(key: string): boolean {
  return LOCATION_KEY_RE.test(key)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function isPlausibleLatLonPair(first: number, second: number): boolean {
  const a = Math.abs(first)
  const b = Math.abs(second)
  return (a <= 90 && b <= 180) || (a <= 180 && b <= 90)
}

const SHORT_ASCII_TOKEN_RE = /^[\p{ASCII}]{1,3}$/u

function hiddenTokenRegex(token: string): RegExp {
  const escaped = escapeRegExp(token)
  if (SHORT_ASCII_TOKEN_RE.test(token)) {
    return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'giu')
  }
  return new RegExp(escaped, 'giu')
}

function normalizeHiddenTokens(tokens?: readonly string[]): string[] {
  if (!tokens || tokens.length === 0) return []
  const unique = new Set<string>()
  for (const raw of tokens) {
    const trimmed = raw.trim()
    if (trimmed.length >= 1) unique.add(trimmed)
  }
  return [...unique].sort((a, b) => b.length - a.length)
}

export function containsSecretMarker(text: string): boolean {
  const decoded = decodeAsciiPct(text)
  for (const candidate of decoded === text ? [text] : [text, decoded]) {
    SECRET_ASSIGNMENT_RE.lastIndex = 0
    AUTH_HEADER_RE.lastIndex = 0
    KNOWN_KEY_TOKEN_RE.lastIndex = 0
    URL_USERINFO_RE.lastIndex = 0
    BARE_USERINFO_RE.lastIndex = 0
    if (
      SECRET_ASSIGNMENT_RE.test(candidate) ||
      AUTH_HEADER_RE.test(candidate) ||
      KNOWN_KEY_TOKEN_RE.test(candidate) ||
      SECRET_QUERY_PARAM_RE.test(candidate) ||
      URL_USERINFO_RE.test(candidate) ||
      BARE_USERINFO_RE.test(candidate)
    ) {
      return true
    }
  }
  return false
}

export function containsCoordinates(text: string): boolean {
  DMS_COORD_RE.lastIndex = 0
  if (DMS_COORD_RE.test(text)) return true
  HEMISPHERE_COORD_PAIR_RE.lastIndex = 0
  if (HEMISPHERE_COORD_PAIR_RE.test(text)) return true
  PREFIX_HEMISPHERE_COORD_PAIR_RE.lastIndex = 0
  if (PREFIX_HEMISPHERE_COORD_PAIR_RE.test(text)) return true
  LABELED_COORD_RE.lastIndex = 0
  if (LABELED_COORD_RE.test(text)) return true
  GEO_URI_COORD_RE.lastIndex = 0
  if (GEO_URI_COORD_RE.test(text)) return true
  LABELED_PAIR_COORD_RE.lastIndex = 0
  if (LABELED_PAIR_COORD_RE.test(text)) return true

  for (const regex of [DECIMAL_COORD_PAIR_RE, COMMA_DECIMAL_COORD_PAIR_RE]) {
    regex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(text)) !== null) {
      const first = Number(match[1])
      const second = Number(match[2])
      if (
        Number.isFinite(first) &&
        Number.isFinite(second) &&
        isPlausibleLatLonPair(first, second)
      ) {
        return true
      }
    }
  }
  return false
}

export function scrubCoordinates(text: string): string {
  let out = text
    .replace(DMS_COORD_RE, '[redacted]')
    .replace(HEMISPHERE_COORD_PAIR_RE, '[redacted]')
    .replace(PREFIX_HEMISPHERE_COORD_PAIR_RE, '[redacted]')
    .replace(GEO_URI_COORD_RE, '[redacted]')
    .replace(LABELED_PAIR_COORD_RE, '[redacted]')
    .replace(LABELED_COORD_RE, '[redacted]')

  for (const regex of [DECIMAL_COORD_PAIR_RE, COMMA_DECIMAL_COORD_PAIR_RE]) {
    out = out.replace(regex, (full, firstStr: string, secondStr: string) => {
      const first = Number(firstStr)
      const second = Number(secondStr)
      return Number.isFinite(first) &&
        Number.isFinite(second) &&
        isPlausibleLatLonPair(first, second)
        ? '[redacted]'
        : full
    })
  }

  return out
}

export function containsHiddenPlaceText(
  text: string,
  hiddenPlaceTokens?: readonly string[],
): boolean {
  const normalized = normalizeHiddenTokens(hiddenPlaceTokens)
  for (const token of normalized) {
    if (hiddenTokenRegex(token).test(text)) return true
  }
  return false
}

export function scrubHiddenPlaceText(text: string, hiddenPlaceTokens?: readonly string[]): string {
  const normalized = normalizeHiddenTokens(hiddenPlaceTokens)
  let out = text
  for (const token of normalized) {
    out = out.replace(hiddenTokenRegex(token), '[redacted]')
  }
  return out
}

export function containsUnsafeLocator(text: string): boolean {
  let badUri = false
  const scrubbed = text.replace(TOKEN_RE, (token) => {
    if (isSafePublicResolverUri(token)) {
      return 'URI'
    }
    if (/^(?:[a-z][a-z0-9+.-]*:\/\/|cas:|file:)/iu.test(token)) {
      badUri = true
    }
    return token
  })
  if (badUri || LOCAL_RESIDUAL_RE.test(scrubbed)) return true
  SCHEME_URI_RE.lastIndex = 0
  for (const uri of scrubbed.match(SCHEME_URI_RE) ?? []) {
    if (!isSafePublicResolverUri(uri)) return true
  }
  return false
}

/**
 * Redact local filesystem paths, unsafe/private URLs, URL userinfo/query secrets,
 * and credential markers from free-form text destined for portable public fields.
 */
export function sanitizePortableText(text: string): string {
  let out = text
    .replace(FILE_URI_TOKEN_RE, '[redacted]')
    .replace(URL_USERINFO_RE, '[redacted]')
    .replace(SCHEME_URI_RE, (uri) => (isSafePublicResolverUri(uri) ? uri : '[redacted]'))
    .replace(BARE_USERINFO_RE, '[redacted]')
    .replace(SECRET_QUERY_PAIR_RE, '[redacted]')
    .replace(AUTH_HEADER_RE, '[redacted]')
    .replace(SECRET_ASSIGNMENT_RE, '[redacted]')
    .replace(KNOWN_KEY_TOKEN_RE, '[redacted]')
    .replace(UNC_PATH_RE, '[redacted]')
    .replace(WINDOWS_PATH_RE, '[redacted]')
    .replace(HOME_PATH_RE, '[redacted]')
    .replace(RELATIVE_DOT_PATH_RE, '[redacted]')
    .replace(UNIX_ABS_PATH_RE, '[redacted]')

  // Clean any remaining standalone slash/backslash/drive tokens that trigger Auditum's unsafe() scan.
  out = out
    .replaceAll('\\', ' ')
    .replace(/\s+\/\s+/gu, ' - ')
    .replace(/^\//u, '')
    .replace(/(?:^|[^a-z0-9_/+.-])[a-z]:(?=[^\s"'<>:])/giu, (match) =>
      match.length === 3 ? `${match[0]}[redacted]` : '[redacted]',
    )
    .trim()

  return out
}

/**
 * Sanitize free-form public prose against unsafe locators, credentials, GPS
 * coordinates, and hidden location labels/tokens.
 */
export function sanitizePublicFieldText(
  text: string,
  hiddenPlaceTokens?: readonly string[],
): string {
  return sanitizePortableText(scrubHiddenPlaceText(scrubCoordinates(text), hiddenPlaceTokens))
}

export function isSafePublicScalarString(
  value: unknown,
  hiddenPlaceTokens?: readonly string[],
): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !containsSecretMarker(value) &&
    !containsUnsafeLocator(value) &&
    !containsCoordinates(value) &&
    !containsHiddenPlaceText(value, hiddenPlaceTokens)
  )
}

/**
 * Partition Cesta `CaptureEvent.equipment` using a strict public allowlist.
 * Only reviewed acoustic hardware/calibration fields remain public; credentials,
 * coordinates, hidden place labels, unsafe locators, and unapproved blobs are
 * isolated for disclosures.
 */
export function partitionCaptureEquipment(
  equipment: Readonly<Record<string, unknown>>,
  options?: { hiddenPlaceTokens?: readonly string[] },
): {
  publicEquipment: Record<string, unknown>
  privateEquipment: Record<string, unknown>
} {
  const hiddenPlaceTokens = options?.hiddenPlaceTokens
  const publicEquipment: Record<string, unknown> = {}
  const privateEquipment: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(equipment)) {
    if (value === undefined) continue
    if (isSensitiveKey(key) || isLocationKey(key)) {
      privateEquipment[key] = structuredClone(value)
      continue
    }

    if (PUBLIC_EQUIPMENT_STRING_KEYS.has(key)) {
      if (isSafePublicScalarString(value, hiddenPlaceTokens)) {
        publicEquipment[key] = value.trim()
      } else if (
        key === 'microphones' &&
        Array.isArray(value) &&
        value.every((entry) => isSafePublicScalarString(entry, hiddenPlaceTokens))
      ) {
        publicEquipment[key] = value.map((entry) => entry.trim())
      } else {
        privateEquipment[key] = structuredClone(value)
      }
      continue
    }

    if (PUBLIC_EQUIPMENT_NUMBER_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        publicEquipment[key] = value
      } else {
        privateEquipment[key] = structuredClone(value)
      }
      continue
    }

    if (key === 'levelStats' && isPlainRecord(value)) {
      const publicStats: Record<string, number> = {}
      const privateStats: Record<string, unknown> = {}
      for (const [statKey, statVal] of Object.entries(value)) {
        if (statVal === undefined) continue
        if (
          PUBLIC_LEVEL_STATS_KEYS.has(statKey) &&
          typeof statVal === 'number' &&
          Number.isFinite(statVal)
        ) {
          publicStats[statKey] = statVal
        } else {
          privateStats[statKey] = structuredClone(statVal)
        }
      }
      if (Object.keys(publicStats).length > 0) publicEquipment.levelStats = publicStats
      if (Object.keys(privateStats).length > 0) privateEquipment.levelStats = privateStats
      continue
    }

    privateEquipment[key] = structuredClone(value)
  }

  return { publicEquipment, privateEquipment }
}

/**
 * Partition `AgentProvenance.parameters` using a strict public allowlist so secrets,
 * credentials, coordinates, hidden place labels, or unapproved blobs never enter
 * public observation layers.
 */
export function partitionAgentParameters(
  parameters: Readonly<Record<string, unknown>>,
  options?: { hiddenPlaceTokens?: readonly string[] },
): {
  publicParameters: Record<string, unknown>
  privateParameters: Record<string, unknown>
} {
  const hiddenPlaceTokens = options?.hiddenPlaceTokens
  const publicParameters: Record<string, unknown> = {}
  const privateParameters: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(parameters)) {
    if (value === undefined) continue
    if (isSensitiveKey(key) || isLocationKey(key) || !PUBLIC_AGENT_PARAM_KEYS.has(key)) {
      privateParameters[key] = structuredClone(value)
      continue
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      publicParameters[key] = value
    } else if (typeof value === 'boolean') {
      publicParameters[key] = value
    } else if (isSafePublicScalarString(value, hiddenPlaceTokens)) {
      publicParameters[key] = value.trim()
    } else if (
      key === 'bandHz' &&
      Array.isArray(value) &&
      value.length === 2 &&
      value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
    ) {
      publicParameters[key] = [...value]
    } else {
      privateParameters[key] = structuredClone(value)
    }
  }

  return { publicParameters, privateParameters }
}
