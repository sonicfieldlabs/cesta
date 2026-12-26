import { createRef } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { translate } from '@cesta/i18n'
import {
  cloneSeedItems,
  seedActivities,
  seedProjects,
  seedProjectTemplates,
  seedUsers,
} from '@cesta/testing'
import { AppShell } from '../src/components/AppShell.js'
import { TabList, TabPanels } from '../src/components/Tabs.js'
import { InboxView } from '../src/features/inbox/InboxView.js'
import { ItemEditor } from '../src/features/item/ItemEditor.js'
import { ItemFilesTab } from '../src/features/item/ItemFilesAndHistoryTabs.js'
import { LibraryView } from '../src/features/library/LibraryView.js'
import { SoundsArchiveView } from '../src/features/library/SoundsArchiveView.js'
import { ListeningArchiveView } from '../src/features/listening/ListeningArchiveView.js'
import { StudyView } from '../src/features/study/StudyView.js'

const archive = {
  projects: seedProjects,
  activities: seedActivities,
  users: seedUsers,
  locale: 'en' as const,
  mediaBaseUrl: '/demo',
}

function mountTabs(group: string) {
  const item = cloneSeedItems().find((entry) => !entry.audioAssets.length)!
  if (group === 'study') {
    render(<StudyView items={[item]} projects={seedProjects} locale="en" onOpenItem={vi.fn()} />)
    return
  }
  if (group === 'inspector') {
    render(
      <LibraryView
        {...archive}
        items={[item]}
        selectedId={item.id}
        onSelect={vi.fn()}
        onOpen={vi.fn()}
        onNewItem={vi.fn()}
        onImport={vi.fn()}
        onExport={vi.fn()}
      />,
    )
    expect(screen.getByRole('columnheader', { name: 'Selected' })).toHaveTextContent('Selected')
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveTextContent('Actions')
    return
  }
  render(
    <ItemEditor
      {...archive}
      item={item}
      currentUser={seedUsers[0]!}
      onBack={vi.fn()}
      onSave={vi.fn()}
      onSubmit={vi.fn()}
      onExport={vi.fn()}
    />,
  )
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(item.title)
}

it('names the Spanish selection and action columns in both archives', () => {
  const props = { ...archive, items: cloneSeedItems(), locale: 'es' as const, onOpenItem: vi.fn() }
  const view = render(<SoundsArchiveView {...props} />)
  const actions = translate('es', 'actions')
  const selected = translate('es', 'selected')
  expect(screen.getByRole('columnheader', { name: selected })).toHaveTextContent(selected)
  expect(screen.getByRole('columnheader', { name: actions })).toHaveTextContent(actions)
  view.rerender(<ListeningArchiveView {...props} />)
  expect(screen.getByRole('columnheader', { name: actions })).toHaveTextContent(actions)
})

describe('workstation tabs', () => {
  it.each(['item', 'study', 'inspector'])(
    'links the %s panels, wraps and restores a single tab stop',
    async (group) => {
      const user = userEvent.setup()
      mountTabs(group)
      const list = screen.getByRole('tablist')
      expect(list).toHaveAccessibleName()
      const tabs = within(list).getAllByRole('tab')
      function check(current: HTMLElement) {
        expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([current])
        expect(current).toHaveFocus()
        expect(within(list).getByRole('tab', { selected: true })).toBe(current)
        const panel = screen.getByRole('tabpanel')
        expect(panel).toHaveAccessibleName()
        for (const tab of tabs) {
          const target = document.getElementById(tab.getAttribute('aria-controls')!)!
          expect(target).toHaveAttribute('aria-labelledby', tab.id)
          if (tab === current) expect(target).toBe(panel)
          else {
            expect(target.hidden).toBe(true)
            expect(target).toBeEmptyDOMElement()
          }
        }
        return panel
      }
      tabs[0]!.focus()
      check(tabs[0]!)
      await user.keyboard('{ArrowLeft}')
      check(tabs.at(-1)!)
      await user.keyboard('{ArrowRight}')
      check(tabs[0]!)
      await user.keyboard('{End}')
      check(tabs.at(-1)!)
      await user.keyboard('{Home}')
      check(tabs[0]!)
      await user.keyboard('{ArrowRight}')
      const panel = check(tabs[1]!)
      await user.tab()
      expect(panel).toHaveFocus()
      await user.tab({ shift: true })
      check(tabs[1]!)
    },
  )

  it('restores the selected tab if a draft guard rejects a click or key', async () => {
    const user = userEvent.setup()
    const tabs = { id: 'sample', values: ['saved', 'draft'], value: 'draft' }
    render(
      <>
        <TabList {...tabs} label="Sections" className="editor-tabs" onChange={() => false}>
          {(label) => label}
        </TabList>
        <TabPanels {...tabs}>Draft text</TabPanels>
      </>,
    )
    const draft = screen.getByRole('tab', { name: 'draft' })
    await user.click(screen.getByRole('tab', { name: 'saved' }))
    expect(draft).toHaveFocus()
    await user.keyboard('{Home}')
    expect(draft).toHaveFocus()
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Draft text')
  })
})

it.each(['en', 'es'] as const)(
  'has one %s audio picker stop with focus return, cancellation, progress and errors',
  async (locale) => {
    const user = userEvent.setup()
    const audioInputRef = createRef<HTMLInputElement>()
    let rejectUpload!: () => void
    const onAttachAudio = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectUpload = reject
        }),
    )
    render(
      <ItemFilesTab
        item={cloneSeedItems()[0]!}
        locale={locale}
        audioInputRef={audioInputRef}
        onAttachAudio={onAttachAudio}
        onRemoveAsset={vi.fn()}
        onAddAttachmentFiles={vi.fn()}
        onUpdateAttachment={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onReorderAttachments={vi.fn()}
      />,
    )
    const trigger = screen.getByRole('button', { name: translate(locale, 'addAudioReference') })
    const input = audioInputRef.current!
    expect(input.hidden).toBe(true)
    expect(input.tabIndex).toBe(-1)
    await user.tab()
    expect(trigger).toHaveFocus()
    await user.tab()
    expect(input).not.toHaveFocus()
    await user.tab({ shift: true })
    expect(trigger).toHaveFocus()
    const choose = vi.spyOn(input, 'click')
    await user.keyboard('{Enter}')
    expect(choose).toHaveBeenCalledOnce()
    trigger.blur()
    fireEvent(input, new Event('cancel'))
    expect(trigger).toHaveFocus()
    expect(screen.getByRole('status')).toHaveTextContent(
      translate(locale, 'audioSelectionCancelled'),
    )
    await user.click(trigger)
    const file = new File(['x'], 'field.wav', { type: 'audio/wav' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(onAttachAudio).toHaveBeenCalledWith(file)
    expect(screen.getByRole('status')).toHaveTextContent('field.wav')
    expect(trigger).toHaveFocus()
    await user.click(trigger)
    expect(choose).toHaveBeenCalledTimes(2)
    rejectUpload()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      translate(locale, 'unableToAttachAudio'),
    )
    expect(trigger).toHaveAttribute('aria-disabled', 'false')
  },
)

it('names the shell landmarks and shows batch fields only while incomplete rows are selected', async () => {
  const user = userEvent.setup()
  render(
    <AppShell
      section="inbox"
      onNavigate={vi.fn()}
      onNewItem={vi.fn()}
      contributorName="Example"
      locale="en"
    >
      <InboxView
        {...archive}
        items={cloneSeedItems()}
        templates={seedProjectTemplates}
        jobs={[]}
        onOpen={vi.fn()}
        onBulkUpdate={vi.fn()}
        onRetryJob={vi.fn()}
        onCreateActivity={vi.fn()}
      />
    </AppShell>,
  )
  expect(screen.getByRole('banner', { name: translate('en', 'workstation') })).toBeInTheDocument()
  expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument()
  expect(screen.getByRole('navigation', { name: 'Mobile navigation' })).toBeInTheDocument()
  const batch = within(screen.getByRole('region', { name: translate('en', 'inboxBulkEditor') }))
  const tags = { name: translate('en', 'inboxAddTags') }
  expect(batch.queryByRole('textbox', tags)).toBeNull()
  await user.click(batch.getByRole('button', { name: translate('en', 'inboxSelectIncomplete') }))
  expect(batch.getByRole('textbox', tags)).toBeVisible()
  await user.click(batch.getByRole('button', { name: translate('en', 'inboxClearSelection') }))
  expect(batch.queryByRole('textbox', tags)).toBeNull()
})
