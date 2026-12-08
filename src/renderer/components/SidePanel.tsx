import { useEffect, useRef, useState } from 'react'
import type { ServerView } from '../../shared/types'
import { ServerAccount } from './servers/ServerLoginDialog'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ChromeInfo, LimitWindow, McpServerInfo, PanelData, RemoteInfo } from '../../shared/types'
import { plural, untilReset, usd } from '../../shared/format'
import { contextLevel } from '../chat/contextLevel'
import { LevelIcon, levelLabel } from '../ui/icons'
import { ContextBreakdown } from './ContextBreakdown'
import { RemoteSection } from './RemoteSection'
import '../ui/meter.css'
import './SidePanel.css'

/** Marks the pane's panel button: a press on it is not a click «past» the drawer. */
export const PANEL_TOGGLE_ATTR = 'data-panel-toggle'

interface Props {
  data: PanelData
  started: boolean
  /** Remote Control of the tab the panel shows. */
  remote: RemoteInfo
  onRemote: (enabled: boolean) => void
  /** Beside the conversation, or slid out over it in a narrow pane. */
  mode: 'docked' | 'drawer'
  /** The pane is the active one: a window-wide Esc is its alone. */
  active: boolean
  /** The drawer asks to close: Esc, or a press outside it. */
  onClose: () => void
  /** Stage 6: a server chat — the server and its Claude account lead the panel. */
  server?: ServerView | undefined
  onServerLogin?: () => void
}

/**
 * Whether an Esc closes this drawer (S2-R23 а). Only the active pane's — the
 * other halves keep theirs — or the drawer the key was pressed inside. A key
 * someone already took is left alone: an open list closes first, and Esc in
 * the input line interrupts the agent (keyPrecedence: `interrupt` takes it).
 */
export function drawerTakesEsc({
  key,
  defaultPrevented,
  active,
  inside
}: {
  key: string
  defaultPrevented: boolean
  active: boolean
  inside: boolean
}): boolean {
  return key === 'Escape' && !defaultPrevented && (active || inside)
}

const MCP_LABEL: Record<McpServerInfo['status'], string> = {
  connected: 'подключён',
  connecting: 'подключается',
  failed: 'упал',
  'needs-auth': 'требует входа',
  pending: 'ждёт',
  disabled: 'выключен'
}

/** What needs the person comes first; the connected ones fold into one line. */
const MCP_ORDER: Record<McpServerInfo['status'], number> = {
  failed: 0,
  'needs-auth': 1,
  connecting: 2,
  pending: 3,
  disabled: 4,
  connected: 5
}

/**
 * A pane's right-hand panel (spec E5: each half of a split has its own):
 * how much room is left, what the plan allows, what is plugged in, and the
 * session it all belongs to.
 *
 * Every number here has a named source (spec 6.5). Where there is no number
 * yet the panel says so rather than showing a confident zero — the difference
 * between «nothing has happened» and «it is zero» matters to someone deciding
 * whether to keep going. Subagents are not here: the pane's «Агенты» layer
 * shows them (этап 4).
 */
export function SidePanel({ data, started, remote, onRemote, mode, active, onClose, server, onServerLogin }: Props): JSX.Element {
  const self = useRef<HTMLElement | null>(null)

  // A drawer is out of the way at once: Esc, or a press anywhere outside it.
  useEffect(() => {
    if (mode !== 'drawer') return
    const onKey = (ev: KeyboardEvent): void => {
      const inside = ev.target instanceof Node && self.current?.contains(ev.target) === true
      if (drawerTakesEsc({ key: ev.key, defaultPrevented: ev.defaultPrevented, active, inside })) onClose()
    }
    const onPress = (ev: PointerEvent): void => {
      const target = ev.target as Element | null
      if (!target || self.current?.contains(target)) return
      // The pane's own panel button closes it by itself.
      if (target.closest?.(`[${PANEL_TOGGLE_ATTR}]`)) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPress)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPress)
    }
  }, [mode, active, onClose])

  const chosen = data.models.find((m) => m.value === data.model)
  // A bridge that is on, or trying to be, leads the panel: its link and QR are what is wanted then.
  const remoteSection = <RemoteSection remote={remote} onToggle={onRemote} />
  const remoteFirst = remote.state !== 'off'
  return (
    <aside className="panel" data-testid="side-panel" data-mode={mode} ref={self} aria-label="Панель сессии">
      {server && (
        <Section title="Сервер">
          <ServerAccount server={server} onLogin={onServerLogin ?? (() => undefined)} />
        </Section>
      )}
      {remoteFirst && remoteSection}

      <Section title="Контекст">
        {data.context ? (
          <div data-testid="panel-context" data-level={contextLevel(data.context.percent)}>
            <div className="panel-line">
              {/* Worked out from the record until the tab's agent reports its own. */}
              <span>
                <span className="panel-context-alert">
                  <LevelIcon
                    level={contextLevel(data.context.percent)}
                    label={levelLabel('context', contextLevel(data.context.percent))}
                  />
                </span>
                {data.context.estimated ? '≈ ' : ''}
                {data.context.percent}% из {Math.round(data.context.max / 1000)}k
                {data.context.estimated ? ' · по записи' : ''}
              </span>
              <span className="panel-dim">{data.context.used.toLocaleString('ru-RU')}</span>
            </div>
            <ContextBreakdown context={data.context} />
          </div>
        ) : (
          <Empty started={started} />
        )}
      </Section>

      <Section title="Лимиты">
        {data.limits.fiveHour || data.limits.sevenDay ? (
          <div data-testid="panel-limits">
            <Limit label="5 часов" window={data.limits.fiveHour} />
            <Limit label="Неделя" window={data.limits.sevenDay} />
          </div>
        ) : (
          <Empty started={started} />
        )}
      </Section>

      <Section title="MCP">
        {data.chrome && <ChromeLine chrome={data.chrome} mcp={data.mcp} />}
        {data.mcp.length > 0 ? <McpList servers={data.mcp} /> : <Empty started={started} text="Серверов нет" />}
      </Section>

      {!remoteFirst && remoteSection}

      {/* One row, not a section: what the session runs on and what it has cost. */}
      <div className="panel-session" data-testid="panel-session">
        <div className="panel-session-title">Сессия</div>
        {data.model || started ? (
          <div className="panel-line">
            {/* Asked for at start; the answer is a moment away, not a turn away. */}
            <span data-testid="panel-model">{data.model ? (chosen?.displayName ?? data.model) : '…'}</span>
            {data.cost && (
              // A resumed conversation is counted by the CLI from when it was opened.
              <span data-testid="panel-cost" className="panel-dim" title={data.cost.sinceOpen ? 'С момента открытия' : 'За сессию'}>
                {usd(data.cost.session)}
              </span>
            )}
          </div>
        ) : (
          <Empty started={started} />
        )}
        {data.projectSettings && (
          <div className="panel-project" data-testid="panel-project-settings">
            <div className="panel-line">
              <span>
                {`Настройки проекта: ${data.projectSettings.hooks} ${plural(data.projectSettings.hooks, 'хук', 'хука', 'хуков')}`}
              </span>
            </div>
            {data.projectSettings.mcpServers.length > 0 && (
              <div className="panel-line">
                <span>свои MCP</span>
                <span className="panel-dim">{data.projectSettings.mcpServers.join(', ')}</span>
              </div>
            )}
            <p className="panel-note">Загружаются вместе с проектом и работают от вашего имени.</p>
          </div>
        )}
      </div>
    </aside>
  )
}

/** The CLI's name for its Claude in Chrome server. */
const CHROME_SERVER = 'claude-in-chrome'

/**
 * «Связь с Chrome» in one line (phone-chrome): what the session asked for,
 * then what the CLI says — its claude-in-chrome server and its /chrome state.
 */
export function chromeView(
  chrome: ChromeInfo,
  mcp: McpServerInfo[]
): { status: McpServerInfo['status']; text: string; title?: string } {
  if (chrome.launch === 'off') return { status: 'disabled', text: 'выключена в настройках' }
  if (chrome.launch === 'unsupported') {
    return { status: 'disabled', text: 'эта версия Claude Code не умеет', title: 'Claude Code не знает флаг --chrome — обновите его' }
  }
  if (chrome.blocked === 'policy') return { status: 'failed', text: 'запрещена организацией' }
  if (chrome.blocked === 'subscription') return { status: 'failed', text: 'нужна подписка claude.ai' }
  const server = mcp.find((s) => s.name === CHROME_SERVER)
  if (chrome.installed === false) {
    return {
      status: 'needs-auth',
      text: 'расширение не найдено',
      title: 'Установите расширение Claude in Chrome: claude.ai/chrome'
    }
  }
  if (server) {
    const status = server.status
    if (status === 'connected') {
      return {
        status,
        text: 'включена',
        title: 'Агент может работать в Chrome через расширение Claude in Chrome; браузер подхватится при первом обращении'
      }
    }
    return { status, text: MCP_LABEL[status] ?? status }
  }
  // Asked for, but the CLI has said nothing of it yet — or, after init, did not wire it up.
  return mcp.length > 0
    ? { status: 'failed', text: 'Claude Code не включил', title: 'Сервер claude-in-chrome не поднялся: нет входа через claude.ai или его запрещает политика' }
    : { status: 'pending', text: 'ждёт' }
}

function ChromeLine({ chrome, mcp }: { chrome: ChromeInfo; mcp: McpServerInfo[] }): JSX.Element {
  const view = chromeView(chrome, mcp)
  return (
    <ul className="panel-mcp" data-testid="panel-chrome" data-state={view.status}>
      <li className={`is-${view.status}`} title={view.title}>
        <span className="panel-mcp-dot" aria-hidden />
        <span className="panel-mcp-name">Chrome</span>
        <span className="panel-dim">{view.text}</span>
      </li>
    </ul>
  )
}

/** Failed, waiting for a sign-in, connecting — each by name; the connected ones as «N подключено». */
function McpList({ servers }: { servers: McpServerInfo[] }): JSX.Element {
  const [open, setOpen] = useState(false)
  const attention = servers
    .filter((s) => s.status !== 'connected')
    .sort((a, b) => MCP_ORDER[a.status] - MCP_ORDER[b.status])
  const connected = servers.filter((s) => s.status === 'connected')
  return (
    <div data-testid="panel-mcp">
      {attention.length > 0 && <McpRows servers={attention} />}
      {connected.length > 0 && (
        <>
          <button
            type="button"
            className="panel-mcp-ok"
            data-testid="panel-mcp-ok"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
          >
            {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span>{`${connected.length} подключено`}</span>
          </button>
          {open && <McpRows servers={connected} />}
        </>
      )}
    </div>
  )
}

function McpRows({ servers }: { servers: McpServerInfo[] }): JSX.Element {
  return (
    <ul className="panel-mcp">
      {servers.map((server) => (
        <li key={server.name} className={`is-${server.status}`}>
          <span className="panel-mcp-dot" aria-hidden />
          <span className="panel-mcp-name">{server.name}</span>
          <span className="panel-dim">{MCP_LABEL[server.status] ?? server.status}</span>
        </li>
      ))}
    </ul>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }): JSX.Element {
  return (
    <section className="panel-section">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

function Empty({ started, text }: { started: boolean; text?: string }): JSX.Element {
  return (
    <div className="panel-empty" data-testid="panel-empty">
      {text ?? (started ? 'Появится после первого ответа' : 'Появится после запуска')}
    </div>
  )
}

/** The same thresholds as the status line under the input (80% and 90%). */
function Bar({ percent }: { percent: number }): JSX.Element {
  return (
    <div className="meter panel-bar" data-level={contextLevel(percent)}>
      <div className="meter-fill" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  )
}

function Limit({ label, window }: { label: string; window: LimitWindow | null }): JSX.Element {
  if (!window) return <div className="panel-line panel-dim">{label} — нет данных</div>
  const percent = Math.round(window.utilization * 100)
  return (
    <div className="panel-limit">
      <div className="panel-line">
        <span>{label}</span>
        <span>{percent}%</span>
      </div>
      <Bar percent={percent} />
      <div className="panel-line panel-dim">
        <span>сброс</span>
        <span>{untilReset(window.resetsAt)}</span>
      </div>
    </div>
  )
}
