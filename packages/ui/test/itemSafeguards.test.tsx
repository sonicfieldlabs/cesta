import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { updateItem, type Item } from '@cesta/domain'
import { cloneSeedItems, seedActivities, seedProjects, seedUsers } from '@cesta/testing'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { formatItemCredit } from '../src/features/item/itemCredit.js'
import { audienceAfterMove, projectedItemPlace } from '../src/features/item/itemAudience.js'

const setup = (item: Item = cloneSeedItems()[0]!) => ({
  item,
  users: seedUsers,
  currentUser: seedUsers[0]!,
  locale: 'en' as const,
  projects: seedProjects,
  activities: seedActivities.map((a) => ({ ...a, defaultVisibility: 'private' as const })),
  onBack: vi.fn(),
  onExport: vi.fn(),
  onArchive: vi.fn(async () => undefined),
  onSave: vi.fn(async (next: Item) => next),
  onSubmit: vi.fn(async (next: Item) => next),
})
const button = (name: string | RegExp) => screen.getByRole('button', { name })
afterEach(() => {
  vi.restoreAllMocks()
})

it('disarms an already confirmed first press when the underlying revision changes', () => {
  const props = setup()
  const view = render(<ItemEditor {...props} />)
  fireEvent.click(button(/Delete Water channel/i))
  const changed = updateItem(
    props.item,
    { title: 'New revision' },
    props.item.revision,
    new Date(),
    props.currentUser.actorId,
  )
  view.rerender(<ItemEditor {...props} item={changed} />)
  const deletion = document.querySelector('.item-tools .danger-button')!
  expect(deletion).toBeDisabled()
  fireEvent.click(deletion)
  expect(props.onArchive).not.toHaveBeenCalled()
})
it('names the linked scores and leaves their Listening Record protected', () => {
  const props = setup()
  const id = props.item.listeningRecords[0]!.id
  render(
    <ItemEditor {...props} referencedRecords={new Map([[id, new Set(['Score A', 'Score B'])]])} />,
  )
  expect(screen.getByText(/Score A · Score B/)).toBeVisible()
  expect(document.querySelector('.record-remove')).toBeDisabled()
})
it('reconciles a trimmed save and requires the same saved version for copying and export', async () => {
  const props = setup()
  const view = render(<ItemEditor {...props} />)
  const input = screen.getByRole('textbox', { name: 'Title' })
  expect(button('Save changes')).toBeDisabled()
  fireEvent.change(input, { target: { value: 'Revised title   ' } })
  fireEvent.click(button('Copy credit'))
  expect(screen.getByRole('alert')).toHaveTextContent('Save or discard')
  fireEvent.click(button('Export · Private'))
  expect(props.onExport).not.toHaveBeenCalled()
  fireEvent.click(button('Save changes'))
  await waitFor(() => expect(input).toHaveValue('Revised title'))
  view.rerender(<ItemEditor {...props} item={props.onSave.mock.calls[0]![0]} />)
  expect(button('Save changes')).toBeDisabled()
  fireEvent.click(button('Export · Private'))
  expect(props.onExport).toHaveBeenCalledWith(expect.objectContaining({ title: 'Revised title' }))
})
it('keeps later typing while an earlier revision is saving', async () => {
  const props = setup()
  let finish!: () => void
  props.onSave.mockImplementationOnce(
    (item) =>
      new Promise((resolve) => {
        finish = () => resolve(item)
      }),
  )
  const view = render(<ItemEditor {...props} />)
  const input = screen.getByRole('textbox', { name: 'Title' })
  fireEvent.change(input, { target: { value: 'One  ' } })
  fireEvent.click(button('Save changes'))
  fireEvent.change(input, { target: { value: 'Two' } })
  finish()
  await screen.findByRole('status')
  view.rerender(<ItemEditor {...props} item={props.onSave.mock.calls[0]![0]} />)
  expect(input).toHaveValue('Two')
  expect(button('Save changes')).toBeEnabled()
})
it('uses an explicit manual fallback if Clipboard API is unavailable', () => {
  const props = setup()
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  try {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    render(<ItemEditor {...props} />)
    fireEvent.click(button('Copy credit'))
    expect(screen.getByLabelText(/manually/)).toHaveValue(
      formatItemCredit(props.item, seedProjects, seedUsers, 'en'),
    )
    expect(screen.queryByText(/copied to clipboard/i)).toBeNull()
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
it('tightens an inherited audience when the Activity changes and records the actual source', async () => {
  const props = setup(cloneSeedItems().find((i) => i.title.startsWith('Railway'))!)
  render(<ItemEditor {...props} />)
  const activity = props.activities.find(
    (a) => a.projectId === props.item.projectId && a.id !== props.item.activityId,
  )!
  fireEvent.change(screen.getByRole('combobox', { name: /Activity/i }), {
    target: { value: activity.id },
  })
  expect(screen.getByRole('combobox', { name: /Visibility/i })).toHaveValue('private')
  fireEvent.click(button('Save changes'))
  await waitFor(() => expect(props.onSave).toHaveBeenCalledTimes(1))
  expect(props.onSave.mock.calls[0]![0]).toMatchObject({
    activityId: activity.id,
    visibility: 'private',
    provenance: { '/visibility': { source: 'inherited', inheritedFromId: activity.id } },
  })
})
it('keeps Private and only preserves broader visibility with explicit agreement', () => {
  const proj = seedProjects[0]!
  const act = { ...seedActivities[0]!, defaultVisibility: 'private' as const }
  const agree = vi.fn(() => true)
  expect(audienceAfterMove(proj, undefined, 'private', agree).visibility).toBe('private')
  expect(agree).not.toHaveBeenCalled()
  expect(audienceAfterMove(proj, act, 'project', agree).visibility).toBe('project')
  expect(agree).toHaveBeenCalledOnce()
  expect(audienceAfterMove(proj, act, 'project', () => false).visibility).toBe('private')
})
it('keeps private labels out of credits and projects the effective location for Map', () => {
  const item = cloneSeedItems()[0]!
  const location = item.locations[0]!
  location.label = 'Private site 44'
  location.privacy = 'exact'
  item.rights.publicLocationPolicy = 'exact'
  const credit = () => formatItemCredit(item, seedProjects, seedUsers, 'en')
  expect(credit()).not.toContain(location.label)
  expect(formatItemCredit(item, seedProjects, seedUsers, 'en', { privateCopy: true })).toContain(
    location.label,
  )
  item.visibility = 'public'
  item.status = 'published'
  Object.assign(item.rights, {
    publicationAllowed: true,
    consentStatus: 'granted',
    sensitivity: 'normal',
  })
  expect(credit()).toContain(location.label)
  for (const privacy of ['area_only', 'blurred'] as const) {
    item.rights.publicLocationPolicy = privacy
    expect(projectedItemPlace(item, location)?.geometry.type).toBe('Polygon')
    expect(credit()).not.toContain(location.label)
  }
  item.rights.publicLocationPolicy = 'hidden'
  expect(projectedItemPlace(item, location)).toBeUndefined()
  item.rights.publicLocationPolicy = 'exact'
  item.rights.consentStatus = 'withdrawn'
  expect(projectedItemPlace(item, location)).toBeUndefined()
  expect(credit()).not.toContain(location.label)
})
