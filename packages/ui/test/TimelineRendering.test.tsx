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
