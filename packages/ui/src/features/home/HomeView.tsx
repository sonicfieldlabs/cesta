import { AudioWaveform, FileText, Headphones, LibraryBig, Search } from 'lucide-react'
import { deriveItemKind, type Item, type Locale, type Project, type StableId } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import { StatusLabel } from '../../components/StatusLabel.js'
import { compareByEventDateDesc, formatDate, itemEventDate, localeTag } from '../../utils.js'

export type HomeDestination = 'composer' | 'sounds' | 'listening' | 'notes' | 'study'

export interface HomeViewProps {
  items: Item[]
  projects: Project[]
  notesCount: number
  compositionsCount: number
  locale: Locale
  onNavigate: (destination: HomeDestination) => void
  onOpenItem?: (id: StableId) => void
}

export function HomeView({
  items,
  projects,
  notesCount,
  compositionsCount,
  locale,
  onNavigate,
  onOpenItem,
}: HomeViewProps) {
  const soundCount = items.filter((item) => item.audioAssets.length > 0).length
  const listeningCount = items.reduce((total, item) => total + currentListeningRecordCount(item), 0)
  const number = new Intl.NumberFormat(localeTag(locale))
  const recentItems = [...items].sort(compareByEventDateDesc).slice(0, 4)

  const destinations = [
    {
      id: 'composer',
      icon: AudioWaveform,
      title: translate(locale, 'composer'),
      description: translate(locale, 'arrangeSoundTextAndListeningRecords'),
      count: compositionsCount,
      unit: translate(locale, compositionsCount === 1 ? 'oneComposition' : 'compositions'),
    },
    {
      id: 'sounds',
      icon: LibraryBig,
      title: translate(locale, 'soundsArchive'),
      description: translate(locale, 'browseEveryItemContainingAudioIncluding'),
      count: soundCount,
      unit: translate(locale, soundCount === 1 ? 'oneWithAudio' : 'itemsWithAudio'),
    },
    {
      id: 'listening',
      icon: Headphones,
      title: translate(locale, 'listeningArchive'),
      description: translate(locale, 'readHumanAndMachineAccountsWithout'),
      count: listeningCount,
      unit: translate(locale, listeningCount === 1 ? 'oneCurrentRecord' : 'currentRecords'),
    },
    {
      id: 'notes',
      icon: FileText,
      title: translate(locale, 'notes'),
      description: translate(locale, 'keepObservationsMemoriesAndReusableWriting'),
      count: notesCount,
      unit: translate(locale, notesCount === 1 ? 'oneNote' : 'settingsNotes'),
    },
    {
      id: 'study',
      icon: Search,
      title: translate(locale, 'study'),
      description: translate(locale, 'separateTechnicalMeasurementsFromInterpretationAnd'),
      count: items.length,
      unit: translate(locale, items.length === 1 ? 'oneAvailable' : 'itemsAvailable'),
    },
  ] as const

  return (
    <section className="standard-page home-page">
      <header className="page-heading">
        <div>
          <span className="eyebrow">{translate(locale, 'digitalListeningWorkstation')}</span>
          <h1>{translate(locale, 'composeListeningSituations')}</h1>
          <p>{translate(locale, 'cestaBringsSoundPlaceMemoryAnd')}</p>
        </div>
        <div
          className="heading-actions"
          role="group"
          aria-label={translate(locale, 'poolFieldSummary')}
        >
          <span>
            {number.format(items.length)} {translate(locale, 'settingsItems')}
          </span>
          <span>
            {number.format(projects.length)} {translate(locale, 'projectsCount')}
          </span>
        </div>
      </header>

      <nav className="settings-list" aria-label={translate(locale, 'workAreas')}>
        {destinations.map(({ id, icon: Icon, title, description, count, unit }) => (
          <article key={id}>
            <Icon aria-hidden="true" />
            <div>
              <h2>{title}</h2>
              <p>{description}</p>
            </div>
            <button className="button button--quiet" type="button" onClick={() => onNavigate(id)}>
              {number.format(count)} {unit}
            </button>
          </article>
        ))}
      </nav>

      {onOpenItem && recentItems.length > 0 && (
        <section aria-labelledby="home-recent-heading">
          <header className="section-heading">
            <div>
              <h2 id="home-recent-heading">{translate(locale, 'recentItems')}</h2>
              <span>{translate(locale, 'archiveActivity')}</span>
            </div>
          </header>
          <div className="timeline-list">
            {recentItems.map((item, index) => (
              <article key={item.id}>
                <time dateTime={itemEventDate(item)}>
                  {formatDate(itemEventDate(item), locale)}
                </time>
                <span className="timeline-node" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <button type="button" onClick={() => onOpenItem(item.id)}>
                  <strong>{item.title}</strong>
                  <span>{translate(locale, deriveItemKind(item) ?? 'draft')}</span>
                </button>
                <StatusLabel status={item.status} locale={locale} />
              </article>
            ))}
          </div>
        </section>
      )}
    </section>
  )
}

function currentListeningRecordCount(item: Item): number {
  const revisedIds = new Set(
    item.listeningRecords.flatMap((record) =>
      record.revisesRecordId ? [record.revisesRecordId] : [],
    ),
  )
  return item.listeningRecords.filter((record) => !revisedIds.has(record.id)).length
}
