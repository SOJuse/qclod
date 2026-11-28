import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleStop, ScrollText } from 'lucide-react'
import { clip, compactNumber } from '../../../shared/format'
import type { CostRates, RibbonItem } from '../../../shared/types'
import { elapsedMs, type AgentNode } from '../../agents/agentModel'
import { boardGroups, cardTime, lastCalls, neighbour, nowLine } from '../../agents/board'
import { estimateCost, usd } from '../../agents/cost'
import { useStopAgent } from '../../agents/useStopAgent'
import { AGENT_STATE_LABEL } from '../agentState'
import { STATE_ICON } from '../SubagentCard'

/** What one card draws, and the version it is drawn at: a card is drawn again only when that changes. */
interface CardModel {
  node: AgentNode
  /** «из Explore» — the agent that started this one, if not the main agent. */
  from: { name: string; task: string } | null
  line: string
  version: string
}

const SEP = '\u0001'

function cardModel(node: AgentNode, byId: Map<string, AgentNode>, calls: Map<string, string>): CardModel {
  const parent = node.parentId === null ? undefined : byId.get(node.parentId)
  const from = parent ? { name: parent.label || parent.name, task: parent.task } : null
  const line = nowLine(node, calls.get(node.id))
  const version = [
    node.state,
    node.name,
    node.label ?? '',
    node.task,
    node.background ? 1 : 0,
    node.runs,
    node.startedAt ?? '',
    node.endedAt ?? '',
    node.durationMs ?? '',
    node.tokens ?? '',
    node.model ?? '',
    from ? `${from.name}${SEP}${from.task}` : '',
    line
  ].join(SEP)
  return { node, from, line, version }
}

/** «Explore «Обзор вставки»» — how a button names its agent to a screen reader. */
function who(node: AgentNode): string {
  const kind = node.label ? `${node.name} ${node.label}` : node.name
  return node.task ? `${kind} «${clip(node.task, 60)}»` : kind
}

/** «18k токенов · ≈ $0.0180». */
function costLine(node: AgentNode, rates: CostRates | null): string {
  if (node.tokens === undefined || node.tokens <= 0) return ''
  const cost = estimateCost(node.tokens, node.model, rates)
  return `${compactNumber(node.tokens)} токенов${cost === null ? '' : ` · ≈ ${usd(cost)}`}`
}

interface CardProps {
  tabId: string
  model: CardModel
  /** The clock, for a working agent only; 0 for the rest, so a tick passes them by. */
  now: number
  costRates: CostRates | null
  /** The one card the Tab key lands on (roving focus). */
  active: boolean
  onOpen: (id: string) => void
  onFocusCard: (id: string) => void
}

/**
 * One agent on the board: its kind and task, what it is doing now (or what
 * came of it), its time and cost; «Лента» and, while it works, «Стоп». A
 * click anywhere on it — or Enter — opens its ribbon.
 */
const BoardCard = memo(
  function BoardCard({ tabId, model, now, costRates, active, onOpen, onFocusCard }: CardProps): JSX.Element {
    const { node, from, line } = model
    const running = node.state === 'running'
    const { stopping, error, stop } = useStopAgent(tabId, node.id, running)
    const Icon = STATE_ICON[node.state]
    const time = cardTime(elapsedMs(node, now))
    const problem = node.state !== 'running' && node.state !== 'done'
    const status = problem ? [AGENT_STATE_LABEL[node.state], time].filter(Boolean).join(' · ') : time
    const cost = costLine(node, costRates)
    const name = who(node)
    const tab = active ? 0 : -1
    return (
      <li
        className={`agent-card is-${node.state}`}
        data-testid="agent-card"
        data-node-id={node.id}
        data-state={node.state}
        tabIndex={tab}
        aria-label={`${name}: ${AGENT_STATE_LABEL[node.state]}${line ? `, ${line}` : ''}`}
        onFocus={(ev) => {
          if (ev.target === ev.currentTarget) onFocusCard(node.id)
        }}
        onClick={() => onOpen(node.id)}
      >
        <div className="agent-card-head">
          <span className="agent-card-kind">{node.name}</span>
          {node.label && <span className="agent-card-label">{node.label}</span>}
          {node.background && <span className="agent-badge">фон</span>}
          {node.runs > 1 && <span className="agent-badge">запуск {node.runs}</span>}
          <span className="agent-card-time" data-testid="agent-card-time">
            <Icon size={13} className={running ? 'tool-spin' : undefined} aria-hidden="true" />
            {status && <span>{status}</span>}
          </span>
        </div>
        <div className="agent-card-task" title={node.task}>
          {node.task || 'без описания'}
        </div>
        {from && (
          <div className="agent-card-from" title={from.task}>
            из {from.name}
          </div>
        )}
        {line && (
          <div className="agent-card-now" data-testid="agent-card-now" title={line}>
            {line}
          </div>
        )}
        <div className="agent-card-foot">
          <span className="agent-card-cost">{cost}</span>
          <button
            type="button"
            className="agent-card-btn"
            data-testid="agent-card-open"
            tabIndex={tab}
            aria-label={`Лента агента ${name}`}
            title="Открыть ленту агента — Enter"
            onClick={(ev) => {
              ev.stopPropagation()
              onOpen(node.id)
            }}
          >
            <ScrollText size={13} aria-hidden="true" />
            Лента
          </button>
          {running && (
            <button
              type="button"
              className="agent-card-btn is-stop"
              data-testid="agent-card-stop"
              tabIndex={tab}
              aria-label={`Остановить агента ${name}`}
              title="Остановить этого агента; главный агент продолжит"
              disabled={stopping}
              onClick={(ev) => {
                ev.stopPropagation()
                void stop()
              }}
            >
              <CircleStop size={13} aria-hidden="true" />
              {stopping ? 'Останавливаю…' : 'Стоп'}
            </button>
          )}
        </div>
        {error && (
          <div className="agent-stop-error" data-testid="agent-stop-error" role="status">
            {error}
          </div>
        )}
      </li>
    )
  },
  (a, b) =>
    a.model.version === b.model.version &&
    a.now === b.now &&
    a.active === b.active &&
    a.costRates === b.costRates &&
    a.tabId === b.tabId &&
    a.onOpen === b.onOpen &&
    a.onFocusCard === b.onFocusCard
)

interface Props {
  tabId: string
  nodes: AgentNode[]
  /** The tab's ribbon: each agent's last call is read from it. */
  items: RibbonItem[]
  now: number
  costRates: CostRates | null
  onOpen: (id: string) => void
  /** The card to take the focus once drawn (back from its ribbon); absent — none. */
  focusId?: string
}

/**
 * The chat's agents by how they are doing: «Работают», «Готовы», «Ошибка или
 * остановлены», an empty group left out. The cards flow in a grid that falls
 * to one column in a narrow pane. The arrows move between cards, Enter opens
 * the ribbon, Esc is the layer's.
 */
export function AgentBoard({ tabId, nodes, items, now, costRates, onOpen, focusId }: Props): JSX.Element {
  const calls = useMemo(() => lastCalls(items), [items])
  const groups = useMemo(() => boardGroups(nodes), [nodes])
  const models = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const out = new Map<string, CardModel>()
    for (const node of nodes) out.set(node.id, cardModel(node, byId, calls))
    return out
  }, [nodes, calls])
  const order = useMemo(() => groups.flatMap((g) => g.nodes.map((n) => n.id)), [groups])

  const [activeId, setActiveId] = useState<string | null>(focusId ?? null)
  const active = activeId !== null && order.includes(activeId) ? activeId : (order[0] ?? null)
  const box = useRef<HTMLDivElement | null>(null)

  const cardEl = (id: string): HTMLElement | null =>
    [...(box.current?.querySelectorAll<HTMLElement>('[data-testid="agent-card"]') ?? [])].find(
      (el) => el.getAttribute('data-node-id') === id
    ) ?? null

  useEffect(() => {
    if (focusId !== undefined) cardEl(focusId)?.focus()
    // Only once, as it is drawn: later the person moves the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onFocusCard = useCallback((id: string) => setActiveId(id), [])
  // The layer's own callback is new on every render: a stable one keeps the cards' memo.
  const openRef = useRef(onOpen)
  openRef.current = onOpen
  const open = useCallback((id: string) => openRef.current(id), [])

  function onKeyDown(ev: React.KeyboardEvent<HTMLDivElement>): void {
    const target = ev.target as HTMLElement
    if (target.getAttribute('data-testid') !== 'agent-card') return
    const id = target.getAttribute('data-node-id')
    const from = id === null ? -1 : order.indexOf(id)
    if (from < 0) return
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      open(order[from]!)
      return
    }
    const els = order.map((cid) => cardEl(cid))
    const rects = els.map((el) => {
      const r = el?.getBoundingClientRect()
      return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : { left: 0, top: 0, width: 0, height: 0 }
    })
    const to = neighbour(rects, from, ev.key)
    if (to === null) {
      if (ev.key.startsWith('Arrow')) ev.preventDefault()
      return
    }
    ev.preventDefault()
    setActiveId(order[to]!)
    els[to]?.focus()
    els[to]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <div ref={box} className="agent-board" data-testid="agent-board" onKeyDown={onKeyDown}>
      {groups.map((group) => (
        <section key={group.key} className={`agent-group is-${group.key}`} data-testid="agents-group" data-group={group.key}>
          <h3 className="agent-group-title">
            {group.title}
            <span className="agent-group-count">{group.nodes.length}</span>
          </h3>
          <ul className="agent-cards" aria-label={group.title}>
            {group.nodes.map((node) => (
              <BoardCard
                key={node.id}
                tabId={tabId}
                model={models.get(node.id)!}
                now={node.state === 'running' ? now : 0}
                costRates={costRates}
                active={node.id === active}
                onOpen={open}
                onFocusCard={onFocusCard}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
