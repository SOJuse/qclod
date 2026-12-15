import { useEffect, useId, useRef, useState } from 'react'
import { Folder, MessageSquare, Plus, SendHorizontal, TextCursorInput } from 'lucide-react'
import type { PromptTemplate, SessionSummary, TabId } from '../../shared/types'
import { actionKeys, currentPlatform, formatKeys } from '../app/shortcuts'
import { EXAMPLE_STARTERS, STARTER_BUTTONS } from '../input/starters'
import { fillTemplateVars, firstLine, hasPlaceholder, templateVars, type TemplateVars } from '../input/templates'
import { PathLink } from '../paths/PathLink'
import { shortWhen } from '../../shared/format'
import './EmptyTab.css'

const RECENT_LIMIT = 5
/** A starter's whole text in its preview: past this it is cut, the input shows the rest. */
const PREVIEW_CHARS = 1500

function previewText(text: string): string {
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text
}

function keysOf(id: 'actions' | 'cycleMode'): string {
  return actionKeys(id) ?? ''
}

/** What the starters' block needs from the pane; without it the block is not drawn. */
export interface StarterActions {
  /** Sends the text as the chat's first message, the way the input line would. */
  send(text: string): void
  /** Puts the text into the input line, its first `{{…}}` selected; nothing is sent. */
  insert(text: string): void
  /** Opens the manager: on the starters, or on a new starter for this project. */
  manage(mode: 'list' | 'new'): void
}

interface Props {
  tabId: TabId
  cwd: string
  onOpenSession: (session: SessionSummary) => void
  /** This project's starters, in the owner's order (startersFor). */
  starters?: PromptTemplate[]
  /** What `{{project}}`, `{{branch}}`… become; without it — the folder, today, this machine. */
  vars?: TemplateVars
  starterActions?: StarterActions
  /** Alt+1…6 send a starter: only in the pane the keyboard belongs to, its input empty. */
  hotkeys?: boolean
}

/** A starter as its button uses it: filled in, and whether a hand is still needed. */
interface FilledStarter {
  id: string
  title: string
  text: string
  /** A `{{…}}` is left: the button puts the text in the input instead of sending it. */
  needsFilling: boolean
}

/** Alt+digit alone, by the physical key; AltGr (Ctrl+Alt) is someone typing a character. */
function starterKeyIndex(e: KeyboardEvent): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing || e.repeat) return null
  const digit = /^Digit([1-6])$/.exec(e.code)
  return digit ? Number(digit[1]) - 1 : null
}

/**
 * «Начать с промта»: a button per starter. A click fills the variables and
 * sends; a text with a `{{…}}` left goes to the input line instead, as does
 * Shift+click or the «В поле» button.
 */
function Starters({
  starters,
  vars,
  actions,
  hotkeys
}: {
  starters: PromptTemplate[]
  vars: TemplateVars
  actions: StarterActions
  hotkeys: boolean
}): JSX.Element {
  const previewId = useId()
  const [failed, setFailed] = useState(false)
  const filled: FilledStarter[] = starters.slice(0, STARTER_BUTTONS).map((t) => {
    const text = fillTemplateVars(t.body, vars)
    return { id: t.id, title: t.title, text, needsFilling: hasPlaceholder(text) }
  })
  const more = starters.length - filled.length

  const use = (starter: FilledStarter, intoField: boolean): void => {
    if (intoField || starter.needsFilling) actions.insert(starter.text)
    else actions.send(starter.text)
  }

  const latest = useRef({ filled, use })
  latest.current = { filled, use }
  useEffect(() => {
    if (!hotkeys) return
    const onKey = (e: KeyboardEvent): void => {
      const index = starterKeyIndex(e)
      const starter = index === null ? undefined : latest.current.filled[index]
      // A sheet over the window owns the keys; so does any field but the chat's own input.
      if (!starter || document.querySelector('[aria-modal="true"]')) return
      const field = e.target instanceof Element ? e.target.closest('input, textarea, [contenteditable="true"]') : null
      if (field && !field.hasAttribute('data-composer-input')) return
      e.preventDefault()
      latest.current.use(starter, false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hotkeys])

  const addExamples = (): void => {
    setFailed(false)
    void window.qclod
      .templatesSaveMany(EXAMPLE_STARTERS)
      .then((count) => setFailed(count === 0))
      .catch(() => setFailed(true))
  }

  if (starters.length === 0) {
    return (
      <section className="starters is-empty" data-testid="starters" aria-label="Стартовые промты">
        <p className="starters-pitch">Стартовые промты: свои заготовки для начала чата — одной кнопкой.</p>
        <div className="starters-actions">
          <button
            type="button"
            className="btn btn-sm"
            data-testid="starter-new"
            title="Создать стартовый промт для этого проекта"
            onClick={() => actions.manage('new')}
          >
            Создать
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="starter-examples"
            title="Добавить три примера — их можно изменить или удалить"
            onClick={addExamples}
          >
            Добавить примеры
          </button>
        </div>
        {failed && (
          <p className="starters-pitch" data-testid="starter-examples-failed" role="alert">
            Примеры не сохранились.
          </p>
        )}
      </section>
    )
  }

  const platform = currentPlatform()
  return (
    <section className="starters" data-testid="starters" aria-label="Начать с промта">
      <div className="starters-head">
        <h2 className="starters-title">Начать с промта</h2>
        <div className="starters-actions">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="starter-new"
            title="Создать стартовый промт для этого проекта"
            onClick={() => actions.manage('new')}
          >
            <Plus size={13} aria-hidden="true" />
            Новый стартовый промт
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="starter-manage"
            title="Открыть список стартовых промтов"
            onClick={() => actions.manage('list')}
          >
            Настроить
          </button>
        </div>
      </div>
      <ul className="starters-list">
        {filled.map((starter, index) => {
          const line = firstLine(starter.text)
          return (
            <li key={starter.id} className="starter" data-testid="starter">
              <button
                type="button"
                className="starter-send"
                data-testid="starter-send"
                data-needs-filling={starter.needsFilling ? 'true' : undefined}
                aria-describedby={`${previewId}-${index}`}
                onClick={(e) => use(starter, e.shiftKey)}
              >
                {starter.needsFilling ? (
                  <TextCursorInput size={14} aria-hidden="true" />
                ) : (
                  <SendHorizontal size={14} aria-hidden="true" />
                )}
                <span className="starter-title">{starter.title}</span>
                {line && <span className="starter-line">{line}</span>}
                {hotkeys && <kbd className="starter-keys">{formatKeys(`Alt+${index + 1}`, platform)}</kbd>}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost starter-insert"
                data-testid="starter-insert"
                aria-label={`В поле: «${starter.title}»`}
                title="В поле — вставить без отправки (Shift+клик)"
                onClick={() => use(starter, true)}
              >
                <TextCursorInput size={14} aria-hidden="true" />
              </button>
              <div className="starter-preview" data-testid="starter-preview" id={`${previewId}-${index}`} role="tooltip">
                <p className="starter-preview-note">
                  {starter.needsFilling
                    ? 'Есть места {{…}} для заполнения — промт попадёт в поле ввода.'
                    : 'Отправится первым сообщением:'}
                </p>
                <pre className="starter-preview-text">{previewText(starter.text)}</pre>
              </div>
            </li>
          )
        })}
      </ul>
      {more > 0 && (
        <button
          type="button"
          className="btn btn-sm btn-ghost starters-more"
          data-testid="starter-more"
          title="Все стартовые промты"
          onClick={() => actions.manage('list')}
        >
          Ещё…
        </button>
      )}
    </section>
  )
}

/**
 * What a conversation with nothing in it shows: the folder it works in, the
 * owner's starter prompts, the last few conversations there, and the four
 * keys worth knowing. Without past conversations there is no line about them
 * at all, not an empty one.
 */
export function EmptyTab({
  tabId,
  cwd,
  onOpenSession,
  starters = [],
  vars,
  starterActions,
  hotkeys = false
}: Props): JSX.Element {
  const [recent, setRecent] = useState<SessionSummary[]>([])

  useEffect(() => {
    let current = true
    void window.qclod
      .listHistory(tabId)
      .then((sessions) => {
        if (current) setRecent(sessions.slice(0, RECENT_LIMIT))
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [tabId])

  const tips: Array<{ keys: string; text: string }> = [
    { keys: '/', text: 'команды' },
    { keys: '@', text: 'файлы' },
    { keys: keysOf('actions'), text: 'поиск' },
    { keys: keysOf('cycleMode'), text: 'режим разрешений' }
  ]

  return (
    <div className="empty-tab" data-testid="empty-tab">
      <div className="empty-tab-inner">
        <div className="empty-tab-folder">
          <Folder size={15} aria-hidden="true" />
          <PathLink tabId={tabId} target={{ raw: cwd, absPath: cwd, isDir: true }}>
            {cwd}
          </PathLink>
        </div>

        {starterActions && (
          <Starters
            starters={starters}
            vars={vars ?? templateVars({ cwd, platform: currentPlatform() })}
            actions={starterActions}
            hotkeys={hotkeys}
          />
        )}

        {recent.length > 0 && (
          <ul className="empty-tab-recent" data-testid="empty-recent-list" aria-label="Недавние разговоры">
            {recent.map((session) => (
              <li key={session.id}>
                <button
                  type="button"
                  className="empty-tab-session"
                  data-testid="empty-recent"
                  title={`Открыть разговор: ${session.title}`}
                  onClick={() => onOpenSession(session)}
                >
                  <MessageSquare size={14} aria-hidden="true" />
                  <span className="empty-tab-session-title">{session.title}</span>
                  <span className="empty-tab-session-when">{shortWhen(session.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <ul className="empty-tab-tips" data-testid="empty-tips">
          {tips.map((tip) => (
            <li key={tip.keys}>
              <kbd>{tip.keys}</kbd>
              <span>— {tip.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
