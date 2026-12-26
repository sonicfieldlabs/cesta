import { Bold, FilePlus2, Heading2, Italic, Link2, List, Trash2 } from 'lucide-react'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  ATTACHMENT_MAX_BYTES,
  createBrowserMediaAttachment,
  releaseBrowserAttachment,
} from '@cesta/client'
import {
  createStableId,
  isStableId,
  type Locale,
  type MediaAttachment,
  type Project,
  type WorkstationNote,
  type StableId,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { ConfirmDeleteButton } from '../../components/ConfirmDeleteButton.js'
import { useDraftGuard } from '../../components/draftGuard.js'
import { pendingTabId } from '../workstation/pendingArchive.js'
import { downloadNoteDraft, noteRecovery, type NoteDraft } from './noteRecovery.js'
import { localeTag } from '../../utils.js'
import { AttachmentsPanel } from '../item/AttachmentsPanel.js'

const LEGACY_NOTES_STORAGE_KEY = 'cesta.ui.notes.v0.1'

export interface NotesViewProps {
  projects: Project[]
  locale: Locale
  workspaceId?: StableId
  recoveryScope?: string
  recoveryWriter?: string
  createdByUserId?: StableId
  notes?: WorkstationNote[]
  activeNoteId?: StableId
  onSelectNote?: (id: StableId) => void
  onCreateNote?: () => WorkstationNote
  onUpdateNote?: (id: StableId, update: Partial<WorkstationNote>, expectedRevision?: number) => void
  attachFile?: (note: WorkstationNote, file: File) => Promise<MediaAttachment>
  resolveAttachment?: (attachment: MediaAttachment) => string | undefined
  onDeleteNote?: (id: StableId) => void
}

export function NotesView({
  projects,
  locale,
  workspaceId,
  recoveryScope,
  recoveryWriter,
  createdByUserId,
  notes: controlledNotes,
  activeNoteId,
  onSelectNote,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  attachFile,
  resolveAttachment,
}: NotesViewProps) {
  // Controlled embeds (the app) never read the standalone fallback, so the
  // legacy-notes storage parse is skipped for them.
  const [localNotes, setLocalNotes] = useState<WorkstationNote[]>(() =>
    controlledNotes ? [] : loadLegacyNotes(locale),
  )
  const notes = controlledNotes ?? localNotes
  const [recovery] = useState(() =>
    noteRecovery(
      recoveryScope ?? workspaceId ?? notes[0]?.workspaceId ?? 'notes',
      recoveryWriter ?? pendingTabId(),
    ),
  )
  const [copies, setCopies] = useState(recovery.otherCopies)
  const [draft, setDraft] = useState<NoteDraft | undefined>(recovery.load)
  const [localActiveId, setLocalActiveId] = useState<StableId | ''>(
    () => draft?.id ?? notes[0]?.id ?? '',
  )
  const activeId = activeNoteId ?? localActiveId
  const [view, setView] = useState<'write' | 'preview' | 'split'>('split')
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const latestNotes = useRef(notes)
  useEffect(() => {
    latestNotes.current = notes
  }, [notes])
  const active = notes.find((note) => note.id === activeId) ?? notes[0]

  // Keystrokes edit a local draft; the shared workstation state receives one
  // debounced commit per edit burst, so the whole app does not re-render per
  // keystroke and note revisions count edit sessions rather than characters.
  const [draftConflict, setDraftConflict] = useState(Boolean(draft))
  const conflicted = useRef(draftConflict)
  const [storageFailed, setStorageFailed] = useState(false)
  const draftRef = useRef(draft)
  const updateNoteRef = useRef(onUpdateNote)
  useEffect(() => {
    updateNoteRef.current = onUpdateNote
  }, [onUpdateNote])
  const commitTimer = useRef<number | undefined>(undefined)

  const commitDraft = useCallback((): boolean => {
    if (commitTimer.current !== undefined) {
      window.clearTimeout(commitTimer.current)
      commitTimer.current = undefined
    }
    const pending = draftRef.current
    if (!pending) return true
    if (conflicted.current) return false
    if (updateNoteRef.current) {
      try {
        updateNoteRef.current(
          pending.id,
          { title: pending.title, body: pending.body },
          pending.baseRevision,
        )
        draftRef.current = undefined
        setDraft(undefined)
        return true
      } catch {
        conflicted.current = true
        setDraftConflict(true)
        setStorageFailed(!recovery.store(pending))
        return false
      }
    }
    draftRef.current = undefined
    setDraft(undefined)
    setLocalNotes((current) =>
      current.map((note) =>
        note.id === pending.id
          ? {
              ...note,
              ...(pending.title.trim() ? { title: pending.title } : { title: undefined }),
              body: pending.body,
              updatedAt: new Date().toISOString(),
              revision: note.revision + 1,
            }
          : note,
      ),
    )
    return true
  }, [recovery])

  useDraftGuard(Boolean(draft), undefined, false, () => {
    if (commitDraft()) return true
    const saved = !!draftRef.current && recovery.store(draftRef.current)
    setStorageFailed(!saved)
    if (saved && window.confirm(translate(locale, 'leaveNoteDraft'))) return true
    editorRef.current?.focus()
    return false
  })

  useEffect(() => {
    const flush = () => commitDraft()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [commitDraft])

  const displayTitle =
    draft && active && draft.id === active.id ? draft.title : (active?.title ?? '')
  const displayBody = draft && active && draft.id === active.id ? draft.body : (active?.body ?? '')

  function editDraft(update: Partial<{ title: string; body: string }>) {
    if (!active || (draft && draft.id !== active.id)) return
    const activeNote = active
    const current = draftRef.current ?? draft
    const next = {
      id: activeNote.id,
      baseRevision:
        current && current.id === activeNote.id ? current.baseRevision : activeNote.revision,
      title: current && current.id === activeNote.id ? current.title : (activeNote.title ?? ''),
      body: current && current.id === activeNote.id ? current.body : activeNote.body,
      ...update,
    }
    draftRef.current = next
    setDraft(next)
    if (conflicted.current) {
      setStorageFailed(!recovery.store(next))
      return
    }
    if (commitTimer.current !== undefined) window.clearTimeout(commitTimer.current)
    commitTimer.current = window.setTimeout(commitDraft, 350)
  }

  function selectNote(id: StableId) {
    if (!commitDraft()) return
    setDraft(undefined)
    if (onSelectNote) onSelectNote(id)
    else setLocalActiveId(id)
  }

  function updateActive(update: Partial<WorkstationNote>) {
    if (!active) return
    // Flush any pending debounced title/body edits before updating metadata
    // (such as linked project) so the debounced timer never collides with a
    // bumped note revision.
    if (!commitDraft()) return
    if (onUpdateNote) onUpdateNote(active.id, update)
    else {
      setLocalNotes((current) =>
        current.map((note) =>
          note.id === active.id
            ? {
                ...note,
                ...update,
                updatedAt: new Date().toISOString(),
                revision: note.revision + 1,
              }
            : note,
        ),
      )
    }
  }

  function createNote() {
    if (!commitDraft()) return
    if (onCreateNote) {
      const note = onCreateNote()
      selectNote(note.id)
      setView('write')
      return
    }
    const now = new Date().toISOString()
    const note: WorkstationNote = {
      id: createStableId(),
      workspaceId: workspaceId ?? createStableId(),
      title: translate(locale, 'untitledNote'),
      body: '',
      language: locale,
      tags: [],
      createdByUserId: createdByUserId ?? createStableId(),
      createdAt: now,
      updatedAt: now,
      revision: 1,
    }
    setLocalNotes((current) => [note, ...current])
    selectNote(note.id)
    setView('write')
  }

  function removeNote(id: StableId) {
    if (onDeleteNote) {
      if (commitDraft()) onDeleteNote(id)
      return
    }
    // A pending draft for the removed note must not be resurrected by a
    // later flush.
    if (draftRef.current?.id === id) {
      if (commitTimer.current !== undefined) window.clearTimeout(commitTimer.current)
      commitTimer.current = undefined
      draftRef.current = undefined
      setDraft(undefined)
    }
    const remaining = notes.filter((note) => note.id !== id)
    if (remaining.length) {
      setLocalNotes(remaining)
      if (id === activeId) selectNote(remaining[0]!.id)
      return
    }
    const replacement = starterNote(locale)
    setLocalNotes([replacement])
    selectNote(replacement.id)
  }

  function applyMarkdown(prefix: string, suffix = prefix, placeholder = '') {
    const editor = editorRef.current
    if (!editor || !active) return
    const start = editor.selectionStart
    const end = editor.selectionEnd
    const selected = displayBody.slice(start, end) || placeholder
    const next = `${displayBody.slice(0, start)}${prefix}${selected}${suffix}${displayBody.slice(end)}`
    editDraft({ body: next })
    window.requestAnimationFrame(() => {
      editor.focus()
      editor.setSelectionRange(start + prefix.length, start + prefix.length + selected.length)
    })
  }

  const detached = draft && draft.id !== active?.id
  const conflict = draftConflict && draft && (
    <div className="notes-draft-conflict" role="alert">
      <p>{translate(locale, detached ? 'noteDraftRemoved' : 'noteDraftChanged')}</p>
      {storageFailed && <p>{translate(locale, 'noteDraftStorageFailed')}</p>}
      {detached && <pre>{draft.title + '\n' + draft.body}</pre>}
      <button type="button" onClick={() => downloadNoteDraft(draft)}>
        {translate(locale, 'downloadMyDraft')}
      </button>
      <button
        type="button"
        onClick={() => {
          const stored = recovery.load()
          if (stored && !recovery.clear(stored)) {
            setStorageFailed(true)
            return
          }
          draftRef.current = undefined
          conflicted.current = false
          setDraft(undefined)
          setDraftConflict(false)
          setStorageFailed(false)
        }}
      >
        {translate(locale, detached ? 'discardDraft' : 'loadSavedNote')}
      </button>
    </div>
  )

  if (!active) return conflict || null

  return (
    <section className="notes-page">
      {conflict}
      <aside className="notes-index" aria-label={translate(locale, 'notes')}>
        <div className="notes-index-heading">
          <div>
            <h1>{translate(locale, 'notes')}</h1>
            <span>{notes.length}</span>
          </div>
          <button type="button" onClick={createNote} aria-label={translate(locale, 'newNote')}>
            <FilePlus2 aria-hidden="true" />
          </button>
        </div>
        {copies.length > 0 && (
          <details>
            <summary>{translate(locale, 'otherNoteDrafts')}</summary>
            {copies.map((copy) => (
              <div key={copy.key}>
                <strong>{copy.draft.title || translate(locale, 'untitledNote')}</strong>
                <button type="button" onClick={() => downloadNoteDraft(copy.draft)}>
                  {translate(locale, 'downloadMyDraft')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!window.confirm(translate(locale, 'confirmDiscardNoteDraft'))) return
                    recovery.clear(copy.draft, copy.key)
                    setCopies(recovery.otherCopies())
                  }}
                >
                  {translate(locale, 'discardDraft')}
                </button>
              </div>
            ))}
          </details>
        )}
        <div className="notes-list">
          {notes.map((note) => (
            <button
              key={note.id}
              type="button"
              data-selected={note.id === active.id}
              onClick={() => selectNote(note.id)}
            >
              <strong>{note.title ?? translate(locale, 'untitledNote')}</strong>
              <span>{projectLabel(projects, note.projectId, locale)}</span>
              <small>
                {new Intl.DateTimeFormat(localeTag(locale), {
                  day: 'numeric',
                  month: 'short',
                }).format(new Date(note.updatedAt))}
              </small>
            </button>
          ))}
        </div>
        <p>{translate(locale, 'generalNotesOrNotesLinkedTo')}</p>
      </aside>

      <div className="notes-workspace">
        <header className="notes-header">
          <h2 className="sr-only">{displayTitle || translate(locale, 'untitledNote')}</h2>
          <div>
            <span className="eyebrow">Markdown</span>
            <input
              aria-label={translate(locale, 'noteTitle')}
              readOnly={detached}
              value={displayTitle}
              onChange={(event) => editDraft({ title: event.target.value })}
            />
          </div>
          <label>
            <span>{translate(locale, 'project')}</span>
            <select
              aria-label={translate(locale, 'linkedProject')}
              disabled={draftConflict}
              value={active.projectId ?? ''}
              onChange={(event) =>
                updateActive(
                  event.target.value
                    ? { projectId: event.target.value as StableId }
                    : { projectId: undefined },
                )
              }
            >
              <option value="">{translate(locale, 'generalNote')}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {getLocalizedText(project.title, locale)}
                </option>
              ))}
            </select>
          </label>
          <ConfirmDeleteButton
            className="icon-button"
            locale={locale}
            label={translate(locale, 'deleteNote')}
            onConfirm={() => removeNote(active.id)}
          >
            <Trash2 aria-hidden="true" />
          </ConfirmDeleteButton>
        </header>

        <div
          className="notes-toolbar"
          role="toolbar"
          aria-label={translate(locale, 'textFormatting')}
        >
          <button
            type="button"
            onClick={() => applyMarkdown('**', '**', translate(locale, 'boldText'))}
            aria-label={translate(locale, 'bold')}
          >
            <Bold aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => applyMarkdown('*', '*', translate(locale, 'italicText'))}
            aria-label={translate(locale, 'italic')}
          >
            <Italic aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => applyMarkdown('## ', '', translate(locale, 'heading'))}
            aria-label={translate(locale, 'heading')}
          >
            <Heading2 aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => applyMarkdown('- ', '', translate(locale, 'listItem'))}
            aria-label={translate(locale, 'list')}
          >
            <List aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => applyMarkdown('[', '](https://)', translate(locale, 'notesLink'))}
            aria-label={translate(locale, 'link')}
          >
            <Link2 aria-hidden="true" />
          </button>
          <div className="segmented-control" aria-label={translate(locale, 'noteView')}>
            <button type="button" data-selected={view === 'write'} onClick={() => setView('write')}>
              {translate(locale, 'write')}
            </button>
            <button type="button" data-selected={view === 'split'} onClick={() => setView('split')}>
              {translate(locale, 'split')}
            </button>
            <button
              type="button"
              data-selected={view === 'preview'}
              onClick={() => setView('preview')}
            >
              {translate(locale, 'preview')}
            </button>
          </div>
          <span>{translate(locale, 'localDraft')}</span>
        </div>

        <div className="notes-editor" data-view={view}>
          {view !== 'preview' && (
            <textarea
              ref={editorRef}
              aria-label={translate(locale, 'noteContent')}
              readOnly={detached}
              value={displayBody}
              onChange={(event) => editDraft({ body: event.target.value })}
              placeholder={translate(locale, 'listeningWriteHere')}
              spellCheck
            />
          )}
          {view !== 'write' && (
            <article className="markdown-preview" aria-label={translate(locale, 'markdownPreview')}>
              {displayBody.trim() ? (
                <MarkdownPreview source={displayBody} />
              ) : (
                <p className="empty-note">{translate(locale, 'yourPreviewWillAppearHere')}</p>
              )}
            </article>
          )}
        </div>

        <AttachmentsPanel
          compact
          resolveUrl={resolveAttachment}
          attachments={active.attachments ?? []}
          locale={locale}
          onAddFiles={async (files) => {
            if (files.some((file) => file.size > ATTACHMENT_MAX_BYTES)) {
              throw new Error(translate(locale, 'attachmentTooLarge'))
            }
            const current = active.attachments ?? []
            const added: MediaAttachment[] = []
            try {
              for (const file of files) {
                const attachment = attachFile
                  ? await attachFile(active, file)
                  : await createBrowserMediaAttachment(file, active.id, { visibility: 'private' })
                added.push({ ...attachment, order: current.length + added.length })
              }
              const latest = latestNotes.current.find((note) => note.id === active.id)
              if (
                !latest ||
                JSON.stringify(latest.attachments ?? []) !== JSON.stringify(current) ||
                !commitDraft()
              )
                throw new Error(translate(locale, 'noteAttachmentConflict'))
              updateActive({ attachments: [...current, ...added] })
            } catch (error) {
              if (!attachFile)
                for (const entry of added) releaseBrowserAttachment(active.id, entry.id)
              throw error
            }
          }}
          onUpdate={async (attachmentId, changes) => {
            const next = (active.attachments ?? []).map((entry) => {
              if (entry.id === attachmentId) return { ...entry, ...changes }
              if (changes.isCover && entry.isCover) return { ...entry, isCover: false }
              return entry
            })
            updateActive({ attachments: next })
          }}
          onRemove={async (attachmentId) => {
            const remaining = (active.attachments ?? [])
              .filter((entry) => entry.id !== attachmentId)
              .map((entry, index) => ({ ...entry, order: index }))
            updateActive({ attachments: remaining.length > 0 ? remaining : undefined })
          }}
          onReorder={async (orderedIds) => {
            const byId = new Map((active.attachments ?? []).map((entry) => [entry.id, entry]))
            const reordered = orderedIds
              .map((id, index) => {
                const entry = byId.get(id)
                return entry ? { ...entry, order: index } : undefined
              })
              .filter((entry): entry is MediaAttachment => Boolean(entry))
            updateActive({ attachments: reordered })
          }}
        />
      </div>
    </section>
  )
}

function MarkdownPreview({ source }: { source: string }) {
  let level = 2
  return source.split('\n').map((line, index) => {
    const heading = /^#{1,3} /u.exec(line)?.[0]
    if (heading) {
      level = Math.min(level + 1, heading.length + 1)
      const Heading = `h${level}` as 'h3' | 'h4' | 'h5'
      return (
        <Heading data-depth={heading.length - 1} key={index}>
          {renderInline(line.slice(heading.length))}
        </Heading>
      )
    }
    if (/^[-*]\s/u.test(line))
      return (
        <div className="markdown-list-item" key={index}>
          <span>•</span>
          <p>{renderInline(line.slice(2))}</p>
        </div>
      )
    if (line.startsWith('> '))
      return <blockquote key={index}>{renderInline(line.slice(2))}</blockquote>
    if (!line.trim()) return <div className="markdown-space" key={index} />
    return <p key={index}>{renderInline(line)}</p>
  })
}

function renderInline(value: string) {
  const tokens = value.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/gu)
  return tokens.map((token, index) => {
    if (token.startsWith('**') && token.endsWith('**'))
      return <strong key={index}>{token.slice(2, -2)}</strong>
    if (token.startsWith('*') && token.endsWith('*'))
      return <em key={index}>{token.slice(1, -1)}</em>
    if (token.startsWith('`') && token.endsWith('`'))
      return <code key={index}>{token.slice(1, -1)}</code>
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/u.exec(token)
    if (link) {
      const href = safeHref(link[2] ?? '')
      return href ? (
        <a key={index} href={href} target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      ) : (
        <span key={index}>{link[1]}</span>
      )
    }
    return <Fragment key={index}>{token}</Fragment>
  })
}

function safeHref(value: string) {
  return /^https?:\/\//iu.test(value) ? value : undefined
}

function starterNote(locale: Locale): WorkstationNote {
  const now = new Date().toISOString()
  return {
    id: createStableId(),
    workspaceId: createStableId(),
    title: translate(locale, 'fieldNotes'),
    body: translate(locale, 'fieldNotesThisNoteCanRemain'),
    language: locale,
    tags: ['field-notes'],
    createdByUserId: createStableId(),
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
}

function loadLegacyNotes(locale: Locale): WorkstationNote[] {
  const storage = getLocalStorage()
  if (storage) {
    try {
      const stored = storage.getItem(LEGACY_NOTES_STORAGE_KEY)
      if (stored) {
        const value = JSON.parse(stored) as Array<{
          id?: string
          title?: string
          body?: string
          projectId?: StableId
          createdAt?: string
          updatedAt?: string
        }>
        if (Array.isArray(value) && value.length) {
          return value.map((note) => ({
            id: isStableId(note.id) ? note.id : createStableId(),
            workspaceId: createStableId(),
            ...(note.projectId ? { projectId: note.projectId } : {}),
            ...(note.title ? { title: note.title } : {}),
            body: note.body ?? '',
            language: locale,
            tags: [],
            createdByUserId: createStableId(),
            createdAt: note.createdAt ?? new Date().toISOString(),
            updatedAt: note.updatedAt ?? note.createdAt ?? new Date().toISOString(),
            revision: 1,
          }))
        }
      }
    } catch {
      // Fall back to an editable starter note when local data cannot be read.
    }
  }
  return [starterNote(locale)]
}

function getLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    return window.localStorage ?? undefined
  } catch {
    return undefined
  }
}

function projectLabel(projects: Project[], projectId: StableId | undefined, locale: Locale) {
  if (!projectId) return translate(locale, 'general')
  const project = projects.find((candidate) => candidate.id === projectId)
  return project ? getLocalizedText(project.title, locale) : translate(locale, 'missingProject')
}
