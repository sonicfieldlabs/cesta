import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Folder,
  Plus,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useRef, useState } from 'react'
import type { ZipProgressStage } from '@cesta/export'
import type {
  Item,
  Locale,
  MetadataRequirement,
  MetadataTemplateField,
  Project,
  ProjectTemplate,
} from '@cesta/domain'
import { getLocalizedText, translate } from '@cesta/i18n'
import { useModalFocusTrap } from '../../components/useModalFocusTrap.js'
import { useDraftDialog, useFormDraft } from '../../components/draftGuard.js'
import { slugify } from '../../utils.js'
import { projectForBundle } from './projectSlug.js'

export interface NewProjectValue {
  title: Project['title']
  description?: Project['description']
}

export function ProjectsView({
  projects,
  templates,
  items,
  locale,
  onCreate,
  onSave,
  onExport,
  onManifest,
  onImport,
  completeExportAvailable = false,
}: {
  projects: Project[]
  templates: ProjectTemplate[]
  items: Item[]
  locale: Locale
  onCreate: (value: NewProjectValue) => void
  onSave: (project: Project, template: ProjectTemplate) => void
  onManifest?: (projectId: Project['id']) => Promise<void>
  onExport: (projectId: Project['id'], contentMode: 'metadata_only' | 'complete') => Promise<void>
  /** Shown when the active archive can supply the bytes for a complete bundle. */
  completeExportAvailable?: boolean
  onImport: (
    file: File,
    signal: AbortSignal,
    onProgress: (stage: 'reading' | ZipProgressStage) => void,
  ) => Promise<void>
}) {
  const importController = useRef<AbortController | null>(null)
  const [importStage, setImportStage] = useState<'reading' | ZipProgressStage | null>(null)
  const [adding, setAdding] = useState(false)
  const [editingProjectId, setEditingProjectId] = useState<Project['id']>()
  const [titleEn, setTitleEn] = useState('')
  const [titleEs, setTitleEs] = useState('')
  const [descriptionEn, setDescriptionEn] = useState('')
  const [descriptionEs, setDescriptionEs] = useState('')
  const editingProject = projects.find((project) => project.id === editingProjectId)
  const editingTemplate = templates.find((template) => template.projectId === editingProjectId)
  const draft = useFormDraft(
    locale,
    adding && Boolean(titleEn || titleEs || descriptionEn || descriptionEs),
    closeCreate,
  )

  function closeCreate() {
    setAdding(false)
    setTitleEn('')
    setTitleEs('')
    setDescriptionEn('')
    setDescriptionEs('')
  }

  async function startImport(file: File) {
    if (importController.current) return
    const controller = new AbortController()
    importController.current = controller
    setImportStage('reading')
    try {
      await onImport(file, controller.signal, setImportStage)
    } finally {
      importController.current = null
      setImportStage(null)
    }
  }

  const importStageText = importStage
    ? {
        reading: translate(locale, 'readingBundle'),
        preflight: translate(locale, 'checkingSizeAndPaths'),
        extracting: translate(locale, 'extractingBundle'),
        complete: translate(locale, 'verifyingBundle'),
        verifying: translate(locale, 'verifyingFilesAndRelationships'),
        committing: translate(locale, 'savingProject'),
      }[importStage]
    : null

  return (
    <section className="standard-page projects-page">
      <header className="page-heading">
        <div>
          <h1>{translate(locale, 'projects')}</h1>
          <p>{translate(locale, 'boundedArchivesWithBilingualLabelsField')}</p>
        </div>
        <div className="heading-actions">
          <label className="button button--quiet project-import-button">
            <Upload aria-hidden="true" />
            {translate(locale, 'importBundle')}
            <input
              className="sr-only"
              type="file"
              accept=".zip,.cesta.zip,application/zip"
              disabled={importStage !== null}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                if (file) void startImport(file)
                event.currentTarget.value = ''
              }}
            />
          </label>
          {importStage && <span role="status">{importStageText}</span>}
          {importStage && importStage !== 'committing' && (
            <button
              className="button button--quiet"
              type="button"
              onClick={() => importController.current?.abort()}
            >
              {translate(locale, 'cancelImport')}
            </button>
          )}
          <button className="button button--primary" type="button" onClick={() => setAdding(true)}>
            {translate(locale, 'addProject')}
            <Plus aria-hidden="true" />
          </button>
        </div>
      </header>

      {adding && (
        <form
          className="project-create-form"
          onKeyDown={draft.escape}
          onFocusCapture={draft.rememberField}
          aria-label={translate(locale, 'createBilingualProject')}
          onSubmit={(event) => {
            event.preventDefault()
            if (!titleEn.trim() || !titleEs.trim()) return
            onCreate({
              title: { en: titleEn.trim(), es: titleEs.trim() },
              ...(descriptionEn.trim() || descriptionEs.trim()
                ? {
                    description: {
                      ...(descriptionEn.trim() ? { en: descriptionEn.trim() } : {}),
                      ...(descriptionEs.trim() ? { es: descriptionEs.trim() } : {}),
                    },
                  }
                : {}),
            })
            closeCreate()
          }}
        >
          <div className="bilingual-grid">
            <label className="field">
              <span>Project title · English</span>
              <input
                autoFocus
                required
                value={titleEn}
                onChange={(event) => setTitleEn(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Título del proyecto · Español</span>
              <input
                required
                value={titleEs}
                onChange={(event) => setTitleEs(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Description · English</span>
              <textarea
                rows={2}
                value={descriptionEn}
                onChange={(event) => setDescriptionEn(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Descripción · Español</span>
              <textarea
                rows={2}
                value={descriptionEs}
                onChange={(event) => setDescriptionEs(event.target.value)}
              />
            </label>
          </div>
          <div className="inline-actions">
            <button
              className="button button--primary"
              type="submit"
              disabled={!titleEn.trim() || !titleEs.trim()}
            >
              {translate(locale, 'createProject')}
            </button>
            <button className="button button--quiet" type="button" onClick={draft.close}>
              {translate(locale, draft.dirty ? 'discardDraft' : 'close')}
            </button>
          </div>
        </form>
      )}

      <div className="project-list">
        {projects.map((project) => {
          const members = items.filter((item) => item.projectId === project.id)
          const count = members.length
          const template = templates.find((candidate) => candidate.projectId === project.id)
          const portable = projectForBundle(project, projects)
          const slugNotice =
            portable === project
              ? ''
              : '\n' + translate(locale, 'projectExportSlug', { slug: portable.slug })
          const submissionFields =
            template?.fields.filter((field) => field.requirement === 'submission').length ?? 0
          return (
            <article key={project.id}>
              <Folder aria-hidden="true" />
              <div>
                <h2>{getLocalizedText(project.title, locale)}</h2>
                <p>
                  {translate(locale, 'localPrivateCopy')} {translate(locale, 'bundleContents')}{' '}
                  {translate(locale, 'backupReview')}
                </p>
                <p>
                  {translate(locale, 'projectMediaCounts', {
                    items: count,
                    audio: members.reduce((n, item) => n + item.audioAssets.length, 0),
                    attachments: members.reduce(
                      (n, item) => n + (item.attachments?.length ?? 0),
                      0,
                    ),
                  })}
                </p>
                {onManifest && (
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => void onManifest(project.id)}
                  >
                    {translate(locale, 'fileManifest')}
                  </button>
                )}
                <p>
                  {getLocalizedText(project.description ?? {}, locale) ||
                    translate(locale, 'noDescriptionYet')}
                </p>
                <div className="project-row-actions">
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => setEditingProjectId(project.id)}
                  >
                    <Settings2 aria-hidden="true" /> {translate(locale, 'configureTemplate')}
                  </button>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => {
                      if (window.confirm(translate(locale, 'confirmMetadata') + slugNotice))
                        void onExport(project.id, 'metadata_only')
                    }}
                  >
                    <Download aria-hidden="true" /> {translate(locale, 'exportMetadataBundle')}
                  </button>
                  {completeExportAvailable && (
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => {
                        if (window.confirm(translate(locale, 'confirmComplete') + slugNotice))
                          void onExport(project.id, 'complete')
                      }}
                    >
                      <Download aria-hidden="true" /> {translate(locale, 'exportCompleteBundle')}
                    </button>
                  )}
                </div>
              </div>
              <dl>
                <div>
                  <dt>{translate(locale, 'items')}</dt>
                  <dd>{count}</dd>
                </div>
                <div>
                  <dt>{translate(locale, 'submitFields')}</dt>
                  <dd>{submissionFields}</dd>
                </div>
                <div>
                  <dt>{translate(locale, 'language')}</dt>
                  <dd>{project.defaultLanguage.toUpperCase()}</dd>
                </div>
              </dl>
            </article>
          )
        })}
      </div>

      {editingProject && editingTemplate && (
        <ProjectTemplateEditor
          key={editingProject.id}
          project={editingProject}
          template={editingTemplate}
          locale={locale}
          onClose={() => setEditingProjectId(undefined)}
          onSave={(project, template) => {
            onSave(project, template)
            setEditingProjectId(undefined)
          }}
        />
      )}
    </section>
  )
}

function ProjectTemplateEditor({
  project,
  template,
  locale,
  onClose,
  onSave,
}: {
  project: Project
  template: ProjectTemplate
  locale: Locale
  onClose: () => void
  onSave: (project: Project, template: ProjectTemplate) => void
}) {
  const [title, setTitle] = useState(structuredClone(project.title))
  const [description, setDescription] = useState(structuredClone(project.description ?? {}))
  const [templateName, setTemplateName] = useState(structuredClone(template.name))
  const [fields, setFields] = useState(structuredClone(template.fields))
  const [defaultVisibility, setDefaultVisibility] = useState(project.defaultVisibility)
  const [defaultLocationPrivacy, setDefaultLocationPrivacy] = useState(
    template.defaultLocationPrivacy,
  )
  const [publicationRequiresConsent, setPublicationRequiresConsent] = useState(
    template.publicationRequiresConsent,
  )
  const [publicationRequiresRightsHolder, setPublicationRequiresRightsHolder] = useState(
    template.publicationRequiresRightsHolder,
  )
  const [newFieldEn, setNewFieldEn] = useState('')
  const [newFieldEs, setNewFieldEs] = useState('')
  const [baseRevisions, setBaseRevisions] = useState({
    project: project.revision,
    template: template.revision,
  })
  const remoteRevision =
    project.revision !== baseRevisions.project || template.revision !== baseRevisions.template
  const close = useDraftDialog(
    locale,
    {
      title,
      description,
      templateName,
      fields,
      defaultVisibility,
      defaultLocationPrivacy,
      publicationRequiresConsent,
      publicationRequiresRightsHolder,
      newFieldEn,
      newFieldEs,
    },
    false,
    onClose,
  )
  const drawerRef = useModalFocusTrap<HTMLElement>(true, close)
  const valid = Boolean(
    title.en?.trim() && title.es?.trim() && templateName.en?.trim() && templateName.es?.trim(),
  )

  function updateRequirement(index: number, requirement: MetadataRequirement) {
    setFields((current) =>
      current.map((field, fieldIndex) =>
        fieldIndex === index
          ? { ...field, requirement, visible: requirement === 'optional' ? field.visible : true }
          : field,
      ),
    )
  }

  function addCustomField() {
    if (!newFieldEn.trim() || !newFieldEs.trim()) return
    const base = slugify(newFieldEn) || `field-${fields.length + 1}`
    let key = `custom:${base}` as MetadataTemplateField['key']
    let suffix = 2
    while (fields.some((field) => field.key === key)) {
      key = `custom:${base}-${suffix}`
      suffix += 1
    }
    setFields((current) => [
      ...current,
      {
        key,
        label: { en: newFieldEn.trim(), es: newFieldEs.trim() },
        visible: true,
        requirement: 'optional',
        editableBy: 'participant',
      },
    ])
    setNewFieldEn('')
    setNewFieldEs('')
  }

  function moveField(index: number, direction: -1 | 1) {
    setFields((current) => {
      const destination = index + direction
      if (destination < 0 || destination >= current.length) return current
      const next = [...current]
      const [field] = next.splice(index, 1)
      if (!field) return current
      next.splice(destination, 0, field)
      return next
    })
  }

  return (
    <div className="configuration-backdrop" role="presentation">
      <aside
        ref={drawerRef}
        className="configuration-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={translate(locale, 'projectTemplateConfiguration')}
        tabIndex={-1}
      >
        <header>
          <div>
            <span className="eyebrow">{translate(locale, 'projectReadiness')}</span>
            <h2>{getLocalizedText(project.title, locale)}</h2>
            <p>{translate(locale, 'configureWhatParticipantsSeeAndWhat')}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={close}
            aria-label={translate(locale, 'closeConfiguration')}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        {remoteRevision && (
          <div className="editor-revision-conflict" role="alert">
            <p>{translate(locale, 'thisConfigurationChangedInAnotherTab')}</p>
            <button
              className="button button--quiet"
              type="button"
              onClick={() => {
                setTitle(structuredClone(project.title))
                setDescription(structuredClone(project.description ?? {}))
                setTemplateName(structuredClone(template.name))
                setFields(structuredClone(template.fields))
                setDefaultVisibility(project.defaultVisibility)
                setDefaultLocationPrivacy(template.defaultLocationPrivacy)
                setPublicationRequiresConsent(template.publicationRequiresConsent)
                setPublicationRequiresRightsHolder(template.publicationRequiresRightsHolder)
                setBaseRevisions({ project: project.revision, template: template.revision })
              }}
            >
              {translate(locale, 'loadSavedVersion')}
            </button>
          </div>
        )}

        <div className="configuration-scroll">
          <section>
            <h3>{translate(locale, 'bilingualProjectLabels')}</h3>
            <div className="bilingual-grid">
              <label className="field">
                <span>Title · English</span>
                <input
                  aria-label="Project title in English"
                  value={title.en ?? ''}
                  onChange={(event) =>
                    setTitle((current) => ({ ...current, en: event.target.value }))
                  }
                />
              </label>
              <label className="field">
                <span>Título · Español</span>
                <input
                  aria-label="Project title in Spanish"
                  value={title.es ?? ''}
                  onChange={(event) =>
                    setTitle((current) => ({ ...current, es: event.target.value }))
                  }
                />
              </label>
              <label className="field">
                <span>Description · English</span>
                <textarea
                  aria-label="Project description in English"
                  rows={2}
                  value={description.en ?? ''}
                  onChange={(event) =>
                    setDescription((current) => ({ ...current, en: event.target.value }))
                  }
                />
              </label>
              <label className="field">
                <span>Descripción · Español</span>
                <textarea
                  aria-label="Project description in Spanish"
                  rows={2}
                  value={description.es ?? ''}
                  onChange={(event) =>
                    setDescription((current) => ({ ...current, es: event.target.value }))
                  }
                />
              </label>
            </div>
          </section>

          <section>
            <h3>{translate(locale, 'templateIdentity')}</h3>
            <div className="bilingual-grid">
              <label className="field">
                <span>Name · English</span>
                <input
                  aria-label="Template name in English"
                  value={templateName.en ?? ''}
                  onChange={(event) =>
                    setTemplateName((current) => ({ ...current, en: event.target.value }))
                  }
                />
              </label>
              <label className="field">
                <span>Nombre · Español</span>
                <input
                  aria-label="Template name in Spanish"
                  value={templateName.es ?? ''}
                  onChange={(event) =>
                    setTemplateName((current) => ({ ...current, es: event.target.value }))
                  }
                />
              </label>
            </div>
          </section>

          <section>
            <h3>{translate(locale, 'fieldRequirements')}</h3>
            <p className="configuration-hint">
              {translate(locale, 'addRenameReorderHideOrRemove')}
            </p>
            <div className="template-field-list">
              {fields.map((field, index) => (
                <article key={field.key}>
                  <label className="template-visible">
                    <input
                      aria-label={`${getLocalizedText(field.label, locale)} field visible`}
                      type="checkbox"
                      checked={field.visible}
                      disabled={field.requirement !== 'optional'}
                      onChange={(event) =>
                        setFields((current) =>
                          current.map((candidate, fieldIndex) =>
                            fieldIndex === index
                              ? { ...candidate, visible: event.target.checked }
                              : candidate,
                          ),
                        )
                      }
                    />
                    {field.visible && <Check aria-hidden="true" />}
                  </label>
                  <div className="template-field-identity">
                    <strong>{getLocalizedText(field.label, locale)}</strong>
                    <small>{field.key}</small>
                    <div className="template-field-labels">
                      <input
                        aria-label={`${field.key} label English`}
                        value={field.label.en ?? ''}
                        onChange={(event) =>
                          setFields((current) =>
                            current.map((candidate, fieldIndex) =>
                              fieldIndex === index
                                ? {
                                    ...candidate,
                                    label: { ...candidate.label, en: event.target.value },
                                  }
                                : candidate,
                            ),
                          )
                        }
                      />
                      <input
                        aria-label={`${field.key} label Spanish`}
                        value={field.label.es ?? ''}
                        onChange={(event) =>
                          setFields((current) =>
                            current.map((candidate, fieldIndex) =>
                              fieldIndex === index
                                ? {
                                    ...candidate,
                                    label: { ...candidate.label, es: event.target.value },
                                  }
                                : candidate,
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                  <select
                    aria-label={`${getLocalizedText(field.label, locale)} requirement`}
                    value={field.requirement}
                    onChange={(event) =>
                      updateRequirement(index, event.target.value as MetadataRequirement)
                    }
                  >
                    <option value="optional">{translate(locale, 'optional')}</option>
                    <option value="submission">{translate(locale, 'requiredAtSubmission')}</option>
                    <option value="publication">
                      {translate(locale, 'requiredAtPublication')}
                    </option>
                  </select>
                  <select
                    aria-label={`${getLocalizedText(field.label, locale)} editor`}
                    value={field.editableBy}
                    onChange={(event) =>
                      setFields((current) =>
                        current.map((candidate, fieldIndex) =>
                          fieldIndex === index
                            ? {
                                ...candidate,
                                editableBy: event.target.value as typeof candidate.editableBy,
                              }
                            : candidate,
                        ),
                      )
                    }
                  >
                    <option value="participant">{translate(locale, 'participant')}</option>
                    <option value="coordinator">{translate(locale, 'coordinator')}</option>
                  </select>
                  <div className="template-field-actions">
                    <button
                      className="icon-button"
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveField(index, -1)}
                      aria-label={`Move ${getLocalizedText(field.label, locale)} up`}
                    >
                      <ArrowUp aria-hidden="true" />
                    </button>
                    <button
                      className="icon-button"
                      type="button"
                      disabled={index === fields.length - 1}
                      onClick={() => moveField(index, 1)}
                      aria-label={`Move ${getLocalizedText(field.label, locale)} down`}
                    >
                      <ArrowDown aria-hidden="true" />
                    </button>
                    <button
                      className="icon-button"
                      type="button"
                      disabled={fields.length === 1}
                      onClick={() =>
                        setFields((current) =>
                          current.filter((_, fieldIndex) => fieldIndex !== index),
                        )
                      }
                      aria-label={`Remove ${getLocalizedText(field.label, locale)}`}
                    >
                      <Trash2 aria-hidden="true" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
            <div className="template-add-field">
              <label className="field">
                <span>New field · English</span>
                <input
                  value={newFieldEn}
                  onChange={(event) => setNewFieldEn(event.target.value)}
                  placeholder="Weather conditions"
                />
              </label>
              <label className="field">
                <span>Nuevo campo · Español</span>
                <input
                  value={newFieldEs}
                  onChange={(event) => setNewFieldEs(event.target.value)}
                  placeholder="Condiciones climáticas"
                />
              </label>
              <button
                className="button button--primary"
                type="button"
                disabled={!newFieldEn.trim() || !newFieldEs.trim()}
                onClick={addCustomField}
              >
                <Plus aria-hidden="true" />
                {translate(locale, 'addField')}
              </button>
            </div>
          </section>

          <section>
            <h3>{translate(locale, 'privacyAndPublication')}</h3>
            <label className="field">
              {translate(locale, 'projectAudience')}
              <select
                value={defaultVisibility}
                onChange={(e) =>
                  setDefaultVisibility(e.target.value as Project['defaultVisibility'])
                }
              >
                {(['private', 'project'] as const).map((v) => (
                  <option key={v} value={v}>
                    {translate(locale, v)}
                  </option>
                ))}
                {!['private', 'project'].includes(defaultVisibility) && (
                  <option value={defaultVisibility} disabled>
                    {translate(locale, defaultVisibility)}
                  </option>
                )}
              </select>
            </label>
            <label className="field">
              <span>{translate(locale, 'defaultLocationPrivacy')}</span>
              <select
                aria-label={translate(locale, 'defaultLocationPrivacy')}
                value={defaultLocationPrivacy}
                onChange={(event) =>
                  setDefaultLocationPrivacy(event.target.value as typeof defaultLocationPrivacy)
                }
              >
                <option value="exact">{translate(locale, 'exact')}</option>
                <option value="blurred">{translate(locale, 'blurred')}</option>
                <option value="area_only">{translate(locale, 'areaOnly')}</option>
                <option value="hidden">{translate(locale, 'hidden')}</option>
              </select>
            </label>
            <label className="check-row">
              <input
                aria-label={translate(locale, 'requirePublicationConsent')}
                type="checkbox"
                checked={publicationRequiresConsent}
                onChange={(event) => setPublicationRequiresConsent(event.target.checked)}
              />
              <span>{translate(locale, 'requireGrantedOrNotRequiredConsent')}</span>
            </label>
            <label className="check-row">
              <input
                aria-label={translate(locale, 'requireAPublicationRightsHolder')}
                type="checkbox"
                checked={publicationRequiresRightsHolder}
                onChange={(event) => setPublicationRequiresRightsHolder(event.target.checked)}
              />
              <span>{translate(locale, 'requireANamedRightsHolderBefore')}</span>
            </label>
          </section>
        </div>

        <footer>
          <button className="button button--quiet" type="button" onClick={close}>
            {translate(locale, 'cancel')}
          </button>
          <button
            className="button button--primary"
            type="button"
            disabled={!valid || remoteRevision}
            onClick={() =>
              onSave(
                { ...project, title, description, defaultVisibility },
                {
                  ...template,
                  name: templateName,
                  fields,
                  defaultLocationPrivacy,
                  publicationRequiresConsent,
                  publicationRequiresRightsHolder,
                },
              )
            }
          >
            {translate(locale, 'saveConfiguration')}
          </button>
        </footer>
      </aside>
    </div>
  )
}
