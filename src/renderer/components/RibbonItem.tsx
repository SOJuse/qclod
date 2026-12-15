import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Image as ImageIcon, Smartphone } from 'lucide-react'
import { clockTime, seconds } from '../../shared/format'
import type { Attachment, RibbonItem as Item } from '../../shared/types'
import type { CardAnswers } from '../chat/cardAnswers'
import type { RowModel } from '../chat/groupRows'
import { CardSummary } from './cards/CardSummary'
import { AutoTag } from './AutoTag'
import { ThinkingRow } from './ThinkingRow'
import { ToolGroup } from './ToolGroup'
import { QuestionCard } from './cards/QuestionCard'
import { NO_STEPS, SubagentCard } from './SubagentCard'
import { ToolCard } from './ToolCard'
import { AttachmentCard, TextGallery } from './attachments/AttachmentCard'
import { attachmentsOf, imagePathsInText } from '../../shared/attachments'
import { Markdown } from '../markdown/Markdown'
import { AgentMessage } from './agents/AgentMessage'
import { CopyButton } from './CopyButton'
import { ERROR_ICON } from '../ui/icons'
import { PIECE, mostlyCyrillic, textPieces } from '../ui/longText'

interface Props {
  item: Item
  /** Set when the row is a folded run of calls; `item` is then its first one. */
  group?: Extract<RowModel, { kind: 'toolGroup' }>
  /** A question the conversation moved past: a line that opens into the old card. */
  stale?: boolean
  /** Every subagent's own items, by its id (childrenByParent), built once per render. */
  byParent: ReadonlyMap<string, Item[]>
  /** The tab's folder: where its commands run. */
  cwd: string
  tabId: string
  onMeasure: (id: string, height: number) => void
  /** How the cards answer the agent. */
  answers: CardAnswers
}

/**
 * Something Qclod itself says. A notice about logging in carries the way to
 * do it: the same login window the setup screen opens. If that window could
 * not be opened, the reason shows under the notice instead of nothing.
 */
export function NoticeRow({
  item,
  tabId
}: {
  item: Extract<Item, { kind: 'notice' }>
  tabId?: string
}): JSX.Element {
  const [loginError, setLoginError] = useState<string | null>(null)

  async function login(): Promise<void> {
    setLoginError(null)
    try {
      await window.qclod.login()
    } catch (err) {
      // Electron wraps the main side's message; only the reason is worth showing.
      const message = err instanceof Error ? err.message : String(err)
      setLoginError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  return (
    <div className={`row-notice is-${item.tone}`}>
      {item.text}
      {item.action === 'login' && (
        <button
          type="button"
          className="row-notice-action"
          data-testid="notice-login"
          title="Откроется окно входа"
          onClick={() => void login()}
        >
          Войти
        </button>
      )}
      {item.action === 'terminal' && tabId && (
        <button
          type="button"
          className="row-notice-action"
          data-testid="notice-terminal"
          title="Откроется окно терминала с Claude Code в папке этой вкладки"
          onClick={() => void window.qclod.openTerminal(tabId)}
        >
          Открыть терминал
        </button>
      )}
      {item.action === 'login' && loginError && (
        <div className="row-notice-error" data-testid="notice-login-error" role="alert">
          <ERROR_ICON size={13} aria-hidden="true" />
          <span>Не удалось открыть окно входа: {loginError}</span>
        </div>
      )}
    </div>
  )
}

type ImageAttachment = Extract<Attachment, { kind: 'image' }>

/**
 * A picture the user sent, as a thumbnail. One with a copy in userData/pastes
 * opens in the default viewer on click; one from an older session has only
 * its bytes and is just shown.
 */
function UserImage({ image, tabId }: { image: ImageAttachment; tabId: string }): JSX.Element {
  const src = image.thumbnail ?? (image.dataBase64 ? `data:${image.mediaType};base64,${image.dataBase64}` : '')
  const size = image.width && image.height ? ` ${image.width}×${image.height}` : ''
  const picture = src ? <img src={src} alt={`Снимок${size}`} /> : <ImageIcon size={20} aria-hidden="true" />
  const path = image.path
  if (!path) {
    return (
      <span className="row-user-image" data-testid="row-user-image" title={`Снимок${size}`}>
        {picture}
      </span>
    )
  }
  return <OpenableImage path={path} tabId={tabId} size={size} picture={picture} />
}

/** A thumbnail whose copy is opened on click; a copy cleaned up since says so. */
function OpenableImage({
  path,
  tabId,
  size,
  picture
}: {
  path: string
  tabId: string
  size: string
  picture: JSX.Element
}): JSX.Element {
  const [gone, setGone] = useState(false)
  return (
    <span className="row-user-image-wrap">
      <button
        type="button"
        className="row-user-image is-openable"
        data-testid="row-user-image"
        title={`Открыть снимок${size}`}
        onClick={() =>
          void window.qclod.openPath(tabId, path).then((result) => setGone(result === null))
        }
      >
        {picture}
      </button>
      {gone && (
        <span className="row-user-image-gone" data-testid="row-user-image-gone" role="status">
          Файл уже удалён
        </span>
      )}
    </span>
  )
}

/**
 * What the person wrote, whole. A long text goes in pieces, each its own text
 * node, so that one long paragraph is not laid out in quadratic time
 * (ui/longText.ts); a long Russian one takes Inter's Cyrillic file for its
 * spaces too (styles/longText.css). It reads, wraps and copies as one.
 */
function UserText({ text }: { text: string }): JSX.Element {
  const pieces = useMemo(() => (text.length > PIECE ? textPieces(text) : null), [text])
  const cyrillic = useMemo(() => pieces !== null && mostlyCyrillic(text), [pieces, text])
  return (
    <div className={cyrillic ? 'row-user-text is-cyrillic' : 'row-user-text'}>
      {pieces ? pieces.map((piece, i) => <span key={i}>{piece}</span>) : text}
    </div>
  )
}

/** A question nobody answered before the talk moved on: one line, the old card behind a click. */
function StaleQuestion({
  item,
  answers
}: {
  item: Extract<Item, { kind: 'question' }>
  answers: CardAnswers
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="card-summary is-stale" data-testid="stale-question">
      <button
        type="button"
        className="card-summary-line"
        aria-expanded={open}
        title="Открыть вопрос"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="card-summary-text">Вопрос остался без ответа</span>
      </button>
      {open && <QuestionCard item={item} answers={answers} focused />}
    </div>
  )
}

/**
 * An item of a kind this window does not know — a ribbon from a newer Qclod,
 * a server's relay ahead of the app: a line that says so, never an empty row.
 */
export function UnknownRow({ kind }: { kind: unknown }): JSX.Element {
  const name = typeof kind === 'string' && kind !== '' ? kind : 'без названия'
  return (
    <div className="row-notice is-info" data-testid="row-unknown">
      Неизвестное событие: {name}
    </div>
  )
}

/** Pictures the answer names by path: a gallery under the text, for the files that exist. */
function AgentTextPictures({ text, tabId }: { text: string; tabId: string }): JSX.Element | null {
  const paths = useMemo(() => imagePathsInText(text), [text])
  return paths.length > 0 ? <TextGallery paths={paths} tabId={tabId} /> : null
}

/**
 * One row of the conversation.
 *
 * Reports its own height so the ribbon can place the rows above and below it
 * without rendering them: a row that streams keeps growing, and the list has
 * to follow it rather than assume a size.
 */
export function RibbonRow({
  item,
  group,
  stale = false,
  byParent,
  cwd,
  tabId,
  onMeasure,
  answers
}: Props): JSX.Element {
  const host = useRef<HTMLDivElement | null>(null)
  /** A folded run is measured under its own id, which the ribbon keeps while the run grows. */
  const rowId = group ? group.id : item.id

  // One observer for the life of the row, not one per render: it reports
  // every change of the row's box by itself, a streaming row's growth included.
  useEffect(() => {
    const el = host.current
    if (!el) return
    const report = (): void => {
      // The observer's last word about a row scrolled out of the window is «0 high»,
      // and it can come before this effect is cleaned up: it is not the row's height.
      if (el.isConnected) onMeasure(rowId, el.getBoundingClientRect().height)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [rowId, onMeasure])

  return (
    <div className="ribbon-row" ref={host} data-row={rowId} data-testid={`ribbon-${group ? 'toolGroup' : item.kind}`}>
      {render()}
    </div>
  )

  function render(): JSX.Element {
    if (group) return <ToolGroup group={group} cwd={cwd} tabId={tabId} />
    switch (item.kind) {
      case 'user':
        return (
          <div className="row-user">
            {item.remote && (
              <div
                className="row-user-from"
                data-testid="user-from-phone"
                title="Написано через Remote Control — с телефона или claude.ai"
              >
                <Smartphone size={12} aria-hidden="true" />
                с телефона
              </div>
            )}
            {/* Sent by Qclod itself — «продолжай» after a crash, a limit or a restart. */}
            {item.auto && (
              <div className="row-user-from" data-testid="user-auto">
                <AutoTag />
              </div>
            )}
            {/* этап 4: written to a subagent; the main agent passes it on. */}
            {item.relay && (
              <div className="row-user-relay" data-testid="user-relay">
                <ArrowRight size={12} aria-hidden="true" />
                агенту {item.relay.agent}:
              </div>
            )}
            <UserText text={item.text} />
            {item.at !== undefined && (
              <div
                className="row-user-time"
                data-testid="user-time"
                title={`Отправлено ${new Date(item.at).toLocaleString('ru-RU')}`}
              >
                {clockTime(item.at)}
              </div>
            )}
            {item.attachments.some((a) => a.kind === 'image') && (
              <div className="row-user-images">
                {item.attachments.map((a, i) =>
                  a.kind === 'image' ? <UserImage key={i} image={a} tabId={tabId} /> : null
                )}
              </div>
            )}
            {item.attachments.some((a) => a.kind === 'file') && (
              <div className="row-user-files">
                {item.attachments.map((a, i) =>
                  a.kind === 'file' ? (
                    <span key={i} className="row-chip">
                      {a.path.split(/[\\/]/).pop()}
                    </span>
                  ) : null
                )}
              </div>
            )}
          </div>
        )

      case 'agentText':
        return (
          <div className={`row-agent${item.streaming ? ' is-streaming' : ''}`}>
            <Markdown text={item.text} tabId={tabId} streaming={item.streaming} />
            {!item.streaming && <AgentTextPictures text={item.text} tabId={tabId} />}
            {!item.streaming && item.text.trim() !== '' && (
              <CopyButton
                text={item.text}
                label="Скопировать ответ"
                className="row-agent-copy"
                testId="copy-answer"
              />
            )}
          </div>
        )

      case 'thinking':
        return <ThinkingRow item={item} />

      case 'tool': {
        const sent = attachmentsOf(item)
        return sent ? <AttachmentCard set={sent} tabId={tabId} /> : <ToolCard item={item} cwd={cwd} tabId={tabId} />
      }
      case 'toolError':
        return <ToolCard item={item} cwd={cwd} tabId={tabId} />

      case 'subagent':
        return (
          <SubagentCard
            item={item}
            steps={byParent.get(item.id) ?? NO_STEPS}
            byParent={byParent}
            cwd={cwd}
            tabId={tabId}
          />
        )

      case 'plan':
      case 'permission':
        // An open one is pinned above the input (PinnedCards) and never a row.
        return <CardSummary item={item} tabId={tabId} />

      case 'question':
        if (item.answers !== null || item.elsewhere) return <CardSummary item={item} tabId={tabId} />
        if (stale) return <StaleQuestion item={item} answers={answers} />
        // An open one is pinned above the input (PinnedCards) and never a row.
        return <></>

      case 'compaction':
        return (
          <div>
            <div className="row-compaction">
              <span>
                контекст сжат{item.trigger === 'manual' ? ' вручную' : ''}
                {/* A boundary that names no sizes freed an unknown amount, not zero. */}
                {item.freedTokens > 0 && ` · освободилось ${item.freedTokens.toLocaleString('ru-RU')} токенов`}
              </span>
            </div>
            {item.summary ? (
              <details className="row-compaction-summary">
                <summary>Что было до сжатия</summary>
                <div className="row-compaction-text">{item.summary}</div>
              </details>
            ) : null}
          </div>
        )

      case 'notice':
        return <NoticeRow item={item} tabId={tabId} />

      case 'agentMessage':
        return <AgentMessage item={item} />

      case 'turnEnd':
        return (
          <div
            className={`row-turn-end${item.failed ? ' is-failed' : ''}`}
            data-testid="turn-end"
            title={new Date(item.at).toLocaleString('ru-RU')}
          >
            {item.failed ? (item.reason ? `Остановлен: ${item.reason} ·` : 'Остановлен') : 'Готово'} в {clockTime(item.at)}
            {item.durationMs ? ` · ${seconds(item.durationMs)}` : ''}
          </div>
        )

      default:
        return <UnknownRow kind={(item as { kind?: unknown }).kind} />
    }
  }
}
