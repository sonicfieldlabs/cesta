import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { TimelineView } from '../src/features/timeline/TimelineView.js'
import { LibraryView } from '../src/features/library/LibraryView.js'

const source = cloneSeedItems().find((item) => item.audioAssets.length === 0)!
const items = Array.from({ length: 130 }, (_, index) => ({
  ...source,
  id: `urn:uuid:019c0000-0000-7000-8000-${String(index + 2000).padStart(12, '0')}` as typeof source.id,
  title: `Timeline record ${String(index).padStart(3, '0')}`,
}))

it('renders the timeline in pages of 60 events', async () => {
  const user = userEvent.setup()
  const onOpen = vi.fn()
  const { container } = render(<TimelineView items={items} locale="en" onOpen={onOpen} />)
  expect(container.querySelectorAll('.timeline-list article')).toHaveLength(60)

  await user.click(screen.getByRole('button', { name: 'Show more (60 of 130)' }))
  expect(container.querySelectorAll('.timeline-list article')).toHaveLength(120)
  await user.click(screen.getByRole('button', { name: 'Show more (120 of 130)' }))
  expect(container.querySelectorAll('.timeline-list article')).toHaveLength(130)
  expect(screen.queryByRole('button', { name: /Show more/ })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: /Timeline record 000/ }))
  expect(onOpen).toHaveBeenCalledWith(items[0]!.id)
})

it('keeps rows stable across parent renders and calls the latest handler', async () => {
  const user = userEvent.setup()
  const firstExport = vi.fn()
  const secondExport = vi.fn()
  const props = {
    items: items.slice(0, 3),
    projects: seedProjects,
    activities: seedActivities,
    users: seedUsers,
    locale: 'en' as const,
    mediaBaseUrl: '',
    onSelect: vi.fn(),
    onOpen: vi.fn(),
    onNewItem: vi.fn(),
    onImport: vi.fn(async () => undefined),
  }
  const view = render(<LibraryView {...props} onExport={firstExport} />)
  // A new handler on a later render reaches memoised rows without re-rendering them.
  view.rerender(<LibraryView {...props} onExport={secondExport} />)
  await user.click(screen.getByRole('button', { name: `Export ${items[0]!.title}` }))
  expect(firstExport).not.toHaveBeenCalled()
  expect(secondExport).toHaveBeenCalledWith(items[0])
})

it('shows each current event and preserves undated local time without inventing UTC', async () => {
  const item = cloneSeedItems().find((item) => item.listeningRecords.length > 1)!
  const record = item.listeningRecords[0]!
  const latest = item.listeningRecords[1]!
  const { container } = render(
    <TimelineView
      items={[
        {
          ...item,
          captureEvents: [],
          listeningRecords: [
            record,
            {
              ...latest,
              revisesRecordId: record.id,
              listenedAt: { local: '2020-01-01T08:05', confirmed: false, source: 'user' },
            },
          ],
        },
      ]}
      locale="en"
      onOpen={vi.fn()}
    />,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Captures and current listenings' }))
  expect(container.querySelectorAll('.timeline-list article')).toHaveLength(1)
  expect(screen.getByRole('heading', { name: 'Undated' })).toBeInTheDocument()
  expect(screen.getByText(/2020-01-01T08:05/)).toBeInTheDocument()
})

it('resolves each event by its own place, including a missing reference and a changed location', async () => {
  const item = cloneSeedItems()[0]!
  const [capture, listening] = item.locations
  const first = item.listeningRecords[0]!
  const second = item.listeningRecords[1]!
  const other = cloneSeedItems()[1]!.locations[0]!
  const date = (hour: number) => ({
    utc: `2026-08-09T${hour}:00:00.000Z`,
    timeZone: 'America/Bogota',
    confirmed: true,
    source: 'user' as const,
  })
  const row = {
    ...item,
    locations: [
      { ...capture!, label: 'Station' },
      { ...listening!, label: 'Courtyard' },
      { ...other, role: 'listening' as const, label: 'Classroom' },
    ],
    captureEvents: [{ ...item.captureEvents[0]!, locationId: capture!.id, startedAt: date(10) }],
    listeningRecords: [
      { ...first, title: 'First', locationId: listening!.id, listenedAt: date(11) },
      { ...second, title: 'Second', locationId: other.id, listenedAt: date(12) },
      { ...first, id: other.id, title: 'Remote', locationId: undefined, listenedAt: date(13) },
    ],
  }
  const onOpen = vi.fn()
  const view = render(<TimelineView items={[row]} locale="en" onOpen={onOpen} />)
  expect(view.container.querySelector('.timeline-list')).toHaveTextContent('Station')
  await userEvent.click(screen.getByRole('button', { name: 'Captures and current listenings' }))
  const events = view.container.querySelectorAll('.timeline-list article')
  expect(events).toHaveLength(4)
  expect(events[0]).toHaveTextContent('Listening place · Unknown')
  expect(events[1]).toHaveTextContent('Listening place · Classroom')
  expect(events[2]).toHaveTextContent('Listening place · Courtyard')
  expect(events[3]).toHaveTextContent('Capture place · Station')
  expect(events[1]).toHaveTextContent('America/Bogota')
  expect(events[1]?.querySelector('time')).toHaveAttribute('dateTime', date(12).utc)
  await userEvent.click(events[1]!.querySelector('button')!)
  expect(onOpen).toHaveBeenCalledWith(row.id)
  view.rerender(
    <TimelineView
      items={[{ ...row, locations: row.locations.slice(0, 2) }]}
      locale="es"
      onOpen={onOpen}
    />,
  )
  expect(events[1]).toHaveTextContent('Lugar de escucha · Desconocido')
})
