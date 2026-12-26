import {
  Activity,
  AudioLines,
  AudioWaveform,
  BookOpen,
  FileText,
  Folder,
  Headphones,
  House,
  Inbox,
  LibraryBig,
  MapPin,
  Mic,
  MoreHorizontal,
  Plus,
  Settings,
  TimerReset,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import type { Locale } from '@cesta/domain'
import { translate } from '@cesta/i18n'
import type { NavigationSection } from '../types.js'
import { useModalFocusTrap } from './useModalFocusTrap.js'

interface NavigationGroup {
  label: string
  items: ReadonlyArray<{ id: NavigationSection; icon: LucideIcon }>
}

function navigationGroups(locale: Locale): ReadonlyArray<NavigationGroup> {
  return [
    {
      label: translate(locale, 'workstation'),
      items: [
        { id: 'home', icon: House },
        { id: 'recorder', icon: Mic },
        { id: 'composer', icon: AudioWaveform },
        { id: 'study', icon: BookOpen },
      ],
    },
    {
      label: translate(locale, 'archives'),
      items: [
        { id: 'sounds', icon: AudioLines },
        { id: 'listening', icon: Headphones },
        { id: 'notes', icon: FileText },
        { id: 'library', icon: LibraryBig },
      ],
    },
    {
      label: translate(locale, 'context'),
      items: [
        { id: 'map', icon: MapPin },
        { id: 'timeline', icon: TimerReset },
        { id: 'activities', icon: Activity },
        { id: 'projects', icon: Folder },
        { id: 'inbox', icon: Inbox },
      ],
    },
    {
      label: translate(locale, 'themeSystem'),
      items: [
        { id: 'profile', icon: UserRound },
        { id: 'settings', icon: Settings },
      ],
    },
  ]
}

// The narrow layout keeps four primary destinations plus the capture action;
// everything else stays reachable through the overflow sheet so no section is
// unreachable on a phone.
const primaryMobileSections: ReadonlyArray<NavigationSection> = ['home', 'composer', 'inbox']

interface AppShellProps {
  section: NavigationSection
  locale: Locale
  onNavigate: (section: NavigationSection) => void
  onNewItem: () => void
  contributorName: string
  children: React.ReactNode
}

export function AppShell({
  section,
  locale,
  onNavigate,
  onNewItem,
  contributorName,
  children,
}: AppShellProps) {
  const [overflowOpen, setOverflowOpen] = useState(false)
  const overflowSheetRef = useModalFocusTrap<HTMLDivElement>(overflowOpen, () =>
    setOverflowOpen(false),
  )
  const groups = navigationGroups(locale)
  const navigation = groups.flatMap((group) => group.items)

  const primary = navigation.filter(({ id }) => primaryMobileSections.includes(id))
  const overflow = navigation.filter(({ id }) => !primaryMobileSections.includes(id))

  function go(next: NavigationSection) {
    setOverflowOpen(false)
    onNavigate(next)
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#cesta-main-content">
        {translate(locale, 'skipToContent')}
      </a>
      <aside className="side-rail" aria-label={translate(locale, 'primaryNavigation')}>
        <span className="wordmark">Cesta</span>
        <nav className="side-navigation" aria-label={translate(locale, 'primaryNavigation')}>
          {groups.map((group) => (
            <div className="nav-group" key={group.label}>
              <span className="nav-group-label">{group.label}</span>
              {group.items.map(({ id, icon: Icon }) => (
                <button
                  className="nav-item"
                  data-selected={section === id}
                  aria-current={section === id ? 'page' : undefined}
                  key={id}
                  type="button"
                  onClick={() => onNavigate(id)}
                >
                  <Icon aria-hidden="true" />
                  <span>{translate(locale, id)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-profile">
          <button type="button" onClick={() => onNavigate('profile')}>
            <span className="profile-avatar" aria-hidden="true">
              {profileInitials(contributorName)}
            </span>
            <span>
              <strong>
                {contributorName === 'Local contributor'
                  ? translate(locale, 'defaultContributorName')
                  : contributorName}
              </strong>
              <small>{translate(locale, 'localArchive')}</small>
            </span>
          </button>
        </div>
      </aside>

      <header className="mobile-topbar" aria-label={translate(locale, 'workstation')}>
        <span className="wordmark">Cesta</span>
        <button
          type="button"
          onClick={() => onNavigate('profile')}
          aria-label={
            profileInitials(contributorName) + ' · ' + translate(locale, 'openAttribution')
          }
        >
          <span className="profile-avatar" aria-hidden="true">
            {profileInitials(contributorName)}
          </span>
        </button>
      </header>

      <main className="app-main" id="cesta-main-content" tabIndex={-1}>
        {children}
      </main>

      {overflowOpen && (
        <div
          className="mobile-overflow-backdrop"
          role="presentation"
          onClick={() => setOverflowOpen(false)}
        >
          <div
            ref={overflowSheetRef}
            className="mobile-overflow-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={translate(locale, 'more')}
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            {overflow.map(({ id, icon: Icon }) => (
              <button
                key={id}
                className="nav-item"
                type="button"
                data-selected={section === id}
                aria-current={section === id ? 'page' : undefined}
                onClick={() => go(id)}
              >
                <Icon aria-hidden="true" />
                <span>{translate(locale, id)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <nav className="mobile-navigation" aria-label={translate(locale, 'mobileNavigation')}>
        {primary.slice(0, 2).map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            data-selected={section === id}
            aria-current={section === id ? 'page' : undefined}
            onClick={() => go(id)}
          >
            <Icon aria-hidden="true" />
            <span>{translate(locale, id)}</span>
          </button>
        ))}
        <button className="mobile-add" type="button" onClick={onNewItem}>
          <Plus aria-hidden="true" />
          <span className="sr-only">{translate(locale, 'newItem')}</span>
        </button>
        {primary.slice(2).map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            data-selected={section === id}
            aria-current={section === id ? 'page' : undefined}
            onClick={() => go(id)}
          >
            <Icon aria-hidden="true" />
            <span>{translate(locale, id)}</span>
          </button>
        ))}
        <button
          type="button"
          data-selected={overflow.some(({ id }) => id === section)}
          aria-current={overflow.some(({ id }) => id === section) ? 'page' : undefined}
          aria-expanded={overflowOpen}
          onClick={() => setOverflowOpen((current) => !current)}
        >
          <MoreHorizontal aria-hidden="true" />
          <span>{translate(locale, 'more')}</span>
        </button>
      </nav>
    </div>
  )
}

function profileInitials(displayName: string): string {
  return displayName
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase())
    .join('')
}
