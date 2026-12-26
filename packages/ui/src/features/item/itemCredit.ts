import { projectedItemPlace } from './itemAudience.js'
import type { Item, Locale, Project, ProjectTemplate, UserProfile } from '@cesta/domain'
import { primaryPlace, projectName, userName } from '../../utils.js'
import { translate } from '@cesta/i18n'

export function formatItemCredit(
  item: Item,
  projects: Project[],
  users: UserProfile[],
  locale: Locale,
  options: { privateCopy?: boolean; template?: ProjectTemplate } = {},
): string {
  const holder =
    item.rights.rightsHolder?.trim() ||
    userName(users, item.captureEvents[0]?.recordistIdentityIds[0] ?? item.ownerUserId)
  const rawDate =
    item.captureEvents[0]?.startedAt?.utc ??
    item.captureEvents[0]?.startedAt?.local ??
    item.createdAt
  const year = /^\d{4}/u.exec(rawDate)?.[0]
  const project = projectName(projects, item.projectId, locale)
  const capture = item.locations.find((location) => location.role === 'capture')
  const projected = capture && projectedItemPlace(item, capture, options.template)
  const place = options.privateCopy
    ? primaryPlace(item, 'capture')
    : projected?.privacy === 'exact'
      ? projected.label
      : projected
        ? translate(locale, 'generalizedPublicArea')
        : undefined
  const parts: string[] = [`"${item.title}"`]
  if (holder) {
    parts.push(year ? `${holder} (${year})` : holder)
  } else if (year) {
    parts.push(`(${year})`)
  }
  if (project) parts.push(project)
  if (place && place !== '—') parts.push(place)
  const licenseLabel = translate(locale, 'license')
  parts.push(`${licenseLabel}: ${item.rights.license}`)
  if (item.institutionalCode?.trim()) {
    const codeLabel = translate(locale, 'code')
    parts.push(`${codeLabel}: ${item.institutionalCode.trim()}`)
  }
  parts.push(`ID: ${item.id}`)
  return parts.join('. ') + '.'
}
