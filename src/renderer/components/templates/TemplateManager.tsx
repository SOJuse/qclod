import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Sparkles, X } from 'lucide-react'
import { TEMPLATE_LIMITS, type PromptTemplate } from '../../../shared/types'
import { moveStarter, orderedStarters } from '../../input/starters'
import { TEMPLATE_VAR_NAMES, templateHits } from '../../input/templates'
import { useTemplates } from '../../state/useTemplates'
import { useModalFocus } from '../../ui/modalFocus'
import './TemplateManager.css'

/**
 * Esc closes the sheet wherever the focus is — also after the button that had
 * it went away (a saved template's «Сохранить»).
 */
export function useEscape(onEscape: () => void): void {
  const latest = useRef(onEscape)
  latest.current = onEscape
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      latest.current()
    }
    // Capture: before anything under the sheet could take the key for itself.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

interface Props {
  /** «Сохранить черновик как шаблон»: the editor opens on a new template with this text. */
  initialBody?: string
  /** A line on top, such as «Сохранено: 3 шаблона.» after «Собрать». */
  notice?: string
  /** 1.1.0: the list opens on the starters only. */
  initialFilter?: TemplateFilter
  /** 1.1.0: the editor opens on a new starter, tied to `currentProject` when there is one. */
  newStarter?: boolean
  /** 1.1.0: the projects the window knows, to tie a starter to. */
  projects?: StarterProject[]
  /** 1.1.0: the active chat's project (projectKey): ticked first in «Только в выбранных». */
  currentProject?: string
  onClose(): void
  onHarvest(): void
  /** Closing gives focus back to the opener; this runs when the opener is gone. */
  onFocusLost?(): void
}

export type TemplateFilter = 'all' | 'starters'

/** A project a starter can be tied to: its key (projectKey), the folder's name, the whole path for the tooltip. */
export interface StarterProject {
  key: string
  name: string
  path: string
}

/** What the editor holds: a new template has no id. */
interface Editing {
  id?: string
  title: string
  body: string
  /** A button on the empty chat. */
  starter: boolean
  /** Every project, or the ticked ones. */
  scope: 'all' | 'chosen'
  projects: string[]
}

const NO_PROJECTS: StarterProject[] = []

const VARS_HINT = `Подставятся сами: ${TEMPLATE_VAR_NAMES.map((n) => `{{${n}}}`).join(', ')} — папка проекта, её путь, ветка Git, сегодняшняя дата и система.`

function blank(body = ''): Editing {
  return { title: '', body, starter: false, scope: 'all', projects: [] }
}

function blankStarter(project: string | undefined): Editing {
  return { title: '', body: '', starter: true, scope: project ? 'chosen' : 'all', projects: project ? [project] : [] }
}

function editingOf(t: PromptTemplate): Editing {
  const projects = t.projects ?? []
  return {
    id: t.id,
    title: t.title,
    body: t.body,
    starter: t.starter === true,
    scope: projects.length > 0 ? 'chosen' : 'all',
    projects
  }
}

/** Where a starter's button shows, for its row: «все проекты», a folder's name, or how many. */
function scopeLabel(t: PromptTemplate, projects: StarterProject[]): string {
  const keys = t.projects ?? []
  if (keys.length === 0) return 'все проекты'
  if (keys.length > 1) return `проектов: ${keys.length}`
  return projects.find((p) => p.key === keys[0])?.name ?? keys[0]!
}

/** The owner's templates in a small sheet, as Ctrl+K looks: find, create, edit, delete. */
export function TemplateManager(props: Props): JSX.Element {
  const templates = useTemplates()
  return <TemplateManagerView {...props} templates={templates} />
}

/**
 * The manager itself, given the list. A change is saved by «Сохранить» only;
 * closing with an unsaved edit lets it go without asking — one action, not a
 * setting (A10).
 */
export function TemplateManagerView({
  templates,
  initialBody,
  notice,
  initialFilter = 'all',
  newStarter = false,
  projects = NO_PROJECTS,
  currentProject,
  onClose,
  onHarvest,
  onFocusLost
}: Props & { templates: PromptTemplate[] }): JSX.Element {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<TemplateFilter>(initialFilter)
  const [editing, setEditing] = useState<Editing | null>(() =>
    initialBody !== undefined ? blank(initialBody) : newStarter ? blankStarter(currentProject) : null
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const sheet = useRef<HTMLDivElement | null>(null)
  const search = useRef<HTMLInputElement | null>(null)
  const bodyField = useRef<HTMLTextAreaElement | null>(null)
  const titleField = useRef<HTMLInputElement | null>(null)
  const trap = useModalFocus(sheet, onFocusLost)
  useEscape(onClose)

  useEffect(() => {
    if (initialBody !== undefined) bodyField.current?.focus()
    else if (newStarter) titleField.current?.focus()
    else search.current?.focus()
    // On open only.
  }, [])

  const full = templates.length >= TEMPLATE_LIMITS.maxCount
  const starters = useMemo(() => orderedStarters(templates), [templates])
  const searching = query.trim() !== ''
  const shown = useMemo(() => {
    // The starters keep the owner's order — the order of the buttons.
    const pool = filter === 'starters' ? starters : templates
    if (!searching) return filter === 'starters' ? pool : [...pool].sort((a, b) => b.updatedAt - a.updatedAt)
    const byId = new Map(pool.map((t) => [t.id, t]))
    return templateHits(pool, query, TEMPLATE_LIMITS.maxCount).map((h) => byId.get(h.id)!)
  }, [templates, starters, filter, query, searching])
  const editedOne = editing?.id !== undefined ? templates.find((t) => t.id === editing.id) : undefined
  // The projects to tick: the known ones, then keys the starter names that the window no longer knows.
  const projectRows = useMemo((): StarterProject[] => {
    const known = new Set(projects.map((p) => p.key))
    const gone = (editing?.projects ?? []).filter((key) => !known.has(key))
    return [...projects, ...gone.map((key) => ({ key, name: key, path: key }))]
  }, [projects, editing?.projects])
  const noProjectTicked = editing?.starter === true && editing.scope === 'chosen' && editing.projects.length === 0

  const open = (next: Editing | null): void => {
    setEditing(next)
    setConfirmDelete(false)
    setFailed(null)
  }

  const save = async (): Promise<void> => {
    if (!editing || editing.body.trim() === '') return
    if (noProjectTicked) return
    const saved = await window.qclod.templatesSave({
      ...(editing.id !== undefined ? { id: editing.id } : {}),
      title: editing.title,
      body: editing.body,
      starter: editing.starter,
      projects: editing.starter && editing.scope === 'chosen' ? editing.projects : []
    })
    if (saved) {
      open(null)
      search.current?.focus()
    }
    else setFailed(full ? 'Шаблонов уже 500 — удалите ненужные.' : 'Не сохранилось.')
  }

  const move = (id: string, step: -1 | 1): void => {
    const drafts = moveStarter(templates, id, step)
    if (drafts.length > 0) void window.qclod.templatesSaveMany(drafts).catch(() => undefined)
  }

  const setScope = (scope: Editing['scope']): void => {
    if (!editing) return
    // «Только в выбранных» starts from the chat's own project.
    const ticked = scope === 'chosen' && editing.projects.length === 0 && currentProject ? [currentProject] : editing.projects
    setEditing({ ...editing, scope, projects: ticked })
  }

  const tick = (key: string, on: boolean): void => {
    if (!editing) return
    const rest = editing.projects.filter((k) => k !== key)
    setEditing({ ...editing, projects: on ? [...rest, key] : rest })
  }

  const remove = async (): Promise<void> => {
    if (editing?.id === undefined) return
    await window.qclod.templatesDelete(editing.id)
    open(null)
    search.current?.focus()
  }

  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <div
        ref={sheet}
        className="sheet template-manager"
        data-testid="template-manager"
        role="dialog"
        aria-modal="true"
        aria-label="Шаблоны"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={trap}
      >
        <header className="sheet-head">
          <h2 className="sheet-title">Шаблоны</h2>
          <button type="button" className="btn btn-sm btn-ghost" aria-label="Закрыть" title="Закрыть" onClick={onClose}>
            <X size={14} aria-hidden="true" />
          </button>
        </header>

        <div className="template-manager-bar">
          <input
            ref={search}
            className="field template-manager-search"
            data-testid="tpl-search"
            placeholder="Найти шаблон"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            data-testid="tpl-new"
            disabled={full}
            onClick={() => open(filter === 'starters' ? blankStarter(currentProject) : blank())}
          >
            <Plus size={14} aria-hidden="true" />
            {filter === 'starters' ? 'Новый стартовый промт' : 'Новый шаблон'}
          </button>
          <button type="button" className="btn" data-testid="tpl-harvest" onClick={onHarvest}>
            <Sparkles size={14} aria-hidden="true" />
            Собрать мои шаблоны
          </button>
        </div>

        <div className="template-filter" role="group" aria-label="Какие шаблоны показать">
          {(['all', 'starters'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="btn btn-sm btn-ghost"
              data-testid={`tpl-filter-${value}`}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? 'Все' : 'Стартовые'}
            </button>
          ))}
        </div>

        <div className="sheet-body template-manager-body">
          {notice && (
            <p className="template-manager-note is-done" data-testid="tpl-notice" role="status">
              {notice}
            </p>
          )}
          {full && (
            <p className="template-manager-note" data-testid="tpl-limit" role="status">
              Шаблонов уже 500 — удалите ненужные.
            </p>
          )}

          {editing && (
            <form
              className="template-editor"
              data-testid="tpl-editor"
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              <label className="template-editor-row">
                <span className="field-label">Название</span>
                <input
                  ref={titleField}
                  className="field"
                  data-testid="tpl-title"
                  maxLength={TEMPLATE_LIMITS.title}
                  value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                />
              </label>
              <label className="template-editor-row">
                <span className="field-label">Текст</span>
                <textarea
                  ref={bodyField}
                  className="field template-editor-body"
                  data-testid="tpl-body"
                  rows={6}
                  maxLength={TEMPLATE_LIMITS.body}
                  value={editing.body}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                />
              </label>
              <p className="field-hint">{'{{…}} — место, которое нужно заполнить: после вставки оно будет выделено.'}</p>
              <p className="field-hint" data-testid="tpl-vars-hint">
                {VARS_HINT}
              </p>
              <label className="template-check">
                <input
                  type="checkbox"
                  data-testid="tpl-starter"
                  checked={editing.starter}
                  onChange={(e) => setEditing({ ...editing, starter: e.target.checked })}
                />
                <span>Стартовый промт — кнопка в начале чата</span>
              </label>
              {editing.starter && (
                <fieldset className="template-scope" data-testid="tpl-scope">
                  <legend className="field-label">Где показывать кнопку</legend>
                  <label className="template-check">
                    <input
                      type="radio"
                      name="tpl-scope"
                      data-testid="tpl-scope-all"
                      checked={editing.scope === 'all'}
                      onChange={() => setScope('all')}
                    />
                    <span>Во всех проектах</span>
                  </label>
                  <label className="template-check">
                    <input
                      type="radio"
                      name="tpl-scope"
                      data-testid="tpl-scope-chosen"
                      checked={editing.scope === 'chosen'}
                      onChange={() => setScope('chosen')}
                    />
                    <span>Только в выбранных</span>
                  </label>
                  {editing.scope === 'chosen' && (
                    <ul className="template-projects" data-testid="tpl-projects">
                      {projectRows.map((p) => (
                        <li key={p.key}>
                          <label className="template-check" title={p.path}>
                            <input
                              type="checkbox"
                              data-testid="tpl-project"
                              data-project={p.key}
                              checked={editing.projects.includes(p.key)}
                              onChange={(e) => tick(p.key, e.target.checked)}
                            />
                            <span>{p.name}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  {editing.scope === 'chosen' && projectRows.length === 0 && (
                    <p className="field-hint">Проектов пока нет: откройте чат в нужной папке.</p>
                  )}
                  {noProjectTicked && projectRows.length > 0 && (
                    <p className="field-hint" data-testid="tpl-scope-empty">
                      Отметьте хотя бы один проект.
                    </p>
                  )}
                </fieldset>
              )}
              {failed && (
                <p className="template-manager-note is-failed" role="alert">
                  {failed}
                </p>
              )}
              {confirmDelete && editedOne ? (
                <div className="template-editor-actions" data-testid="tpl-confirm" role="alert">
                  <span className="template-editor-question">Удалить шаблон «{editedOne.title}»?</span>
                  <button type="button" className="btn btn-danger" data-testid="tpl-delete-confirm" onClick={() => void remove()}>
                    Удалить
                  </button>
                  <button type="button" className="btn" data-testid="tpl-delete-cancel" onClick={() => setConfirmDelete(false)}>
                    Отмена
                  </button>
                </div>
              ) : (
                <div className="template-editor-actions">
                  {editedOne && (
                    <button type="button" className="btn btn-danger" data-testid="tpl-delete" onClick={() => setConfirmDelete(true)}>
                      Удалить
                    </button>
                  )}
                  <button
                    type="submit"
                    className="btn btn-primary"
                    data-testid="tpl-save"
                    disabled={editing.body.trim() === '' || noProjectTicked}
                  >
                    Сохранить
                  </button>
                </div>
              )}
            </form>
          )}

          {templates.length === 0 ? (
            !editing && (
              <p className="template-manager-empty" data-testid="tpl-empty">
                Шаблонов пока нет. Создайте свой или соберите из истории Claude Code.
              </p>
            )
          ) : shown.length === 0 && filter === 'starters' && !searching ? (
            !editing && (
              <p className="template-manager-empty" data-testid="tpl-starters-empty">
                Стартовых промтов пока нет. Создайте новый или отметьте «Стартовый промт» у любого шаблона.
              </p>
            )
          ) : (
            <ul className="template-list" data-testid="tpl-list">
              {shown.map((t) => {
                const place = filter === 'starters' && !searching ? starters.findIndex((s) => s.id === t.id) : -1
                return (
                  <li key={t.id} className="template-item">
                    <button
                      type="button"
                      className={`template-row${editing?.id === t.id ? ' is-selected' : ''}`}
                      data-testid="tpl-item"
                      onClick={() => open(editingOf(t))}
                    >
                      <span className="template-row-title">{t.title}</span>
                      {t.origin === 'harvest' && <span className="template-row-tag">из истории</span>}
                      {t.starter && (
                        <span className="template-row-tag" data-testid="tpl-starter-tag">
                          {filter === 'starters' ? scopeLabel(t, projects) : 'стартовый'}
                        </span>
                      )}
                      <span className="template-row-preview">{t.body.split('\n')[0]}</span>
                    </button>
                    {place >= 0 && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="tpl-up"
                          aria-label={`Выше: «${t.title}»`}
                          title="Выше"
                          disabled={place === 0}
                          onClick={() => move(t.id, -1)}
                        >
                          <ArrowUp size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          data-testid="tpl-down"
                          aria-label={`Ниже: «${t.title}»`}
                          title="Ниже"
                          disabled={place === starters.length - 1}
                          onClick={() => move(t.id, 1)}
                        >
                          <ArrowDown size={14} aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
