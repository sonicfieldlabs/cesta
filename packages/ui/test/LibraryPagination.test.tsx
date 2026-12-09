import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { LibraryView } from '../src/features/library/LibraryView.js'

const source = cloneSeedItems().find((item) => item.audioAssets.length === 0)!
const items = Array.from({ length: 120 }, (_, index) => ({
  ...source,
  id: `urn:uuid:019c0000-0000-7000-8000-${String(index + 1000).padStart(12, '0')}` as typeof source.id,
  title: `Field record ${String(index).padStart(3, '0')}`,
}))

it('bounds rendered Library rows, pages through matches, and follows selected Items', async () => {
  const user = userEvent.setup()
  const props = {
    items,
    projects: seedProjects,
    activities: seedActivities,
    users: seedUsers,
    locale: 'en' as const,
    mediaBaseUrl: '',
    onSelect: vi.fn(),
    onOpen: vi.fn(),
    onNewItem: vi.fn(),
    onImport: vi.fn(async () => undefined),
    onExport: vi.fn(),
  }
  const view = render(<LibraryView {...props} />)
  const table = screen.getByRole('table')
  expect(within(table).getAllByRole('row')).toHaveLength(51)
  expect(screen.getByText('1–50 of 120')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByText('51–100 of 120')).toBeInTheDocument()
  expect(within(table).getAllByRole('row')).toHaveLength(51)
  expect(within(table).queryByText('Field record 000')).not.toBeInTheDocument()

  view.rerender(<LibraryView {...props} selectedId={items[115]!.id} />)
  await waitFor(() => expect(screen.getByText('101–120 of 120')).toBeInTheDocument())
  expect(within(table).getAllByRole('row')).toHaveLength(21)
  expect(screen.getByRole('heading', { name: 'Field record 115' })).toBeInTheDocument()

  await user.type(
    screen.getByRole('textbox', { name: 'Search sounds and listening records' }),
    'Field record 119',
  )
  await waitFor(() => expect(screen.getByText('1–1 of 1')).toBeInTheDocument())
  expect(within(table).getAllByRole('row')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument()
})
