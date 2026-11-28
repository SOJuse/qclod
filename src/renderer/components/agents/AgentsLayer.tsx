import { useEffect, useMemo, useRef, useState } from 'react'
import type { CostRates, RibbonItem, SubagentItem } from '../../../shared/types'
import { agentNodes } from '../../agents/agentModel'
import { availableViews, boardProgress, effectiveView, progressText } from '../../agents/board'
import { usd } from '../../agents/cost'
import { scrollTarget } from '../../agents/graphLayout'
import { useNow } from '../../agents/useNow'
import { useAppStore, type AgentsView } from '../../state/useAppStore'
import { StateView } from '../../ui/StateView'
import { AgentBoard } from './AgentBoard'
import { AgentGraph } from './AgentGraph'
import { AgentTimeline } from './AgentTimeline'
import { AgentView } from './AgentView'
import './AgentsLayer.css'

const VIEW_LABEL: Record<AgentsView, { label: string; hint: string }> = {
  board: { label: 'Доска', hint: 'Кто работает, кто готов' },
  timeline: { label: 'Таймлайн', hint: 'Кто когда работал' },
  graph: { label: 'Граф', hint: 'Кто кого запустил' }
}

/**
 * The card each tab's board gives the focus back to, set on the way back from
 * that agent's ribbon (the ribbon replaced the board, and the card with it).
 */
const backTo = new Map<string, string>()

interface Props {
  tabId: string
  items: RibbonItem[]
  costRates: CostRates | null
  /** The card whose own ribbon is open (layerByTab[tabId].agentId); absent — all the agents. */
  agentId?: string
}

/**
 * The layer's body: one agent's own ribbon if `agentId` names a subagent card
 * of this chat, otherwise all of them. A card that is gone (a new session)
 * falls back to all of them.
 */
export function AgentsLayer({ agentId, ...rest }: Props): JSX.Element {
  const card = useMemo(
    () => (agentId === undefined ? undefined : rest.items.find((i): i is SubagentItem => i.kind === 'subagent' && i.id === agentId)),
    [agentId, rest.items]
  )
  if (card) {
    return (
      <AgentView
        {...rest}
        card={card}
        onBack={() => {
          backTo.set(rest.tabId, card.id)
          useAppStore.getState().openAgents(rest.tabId)
        }}
      />
    )
  }
  return <AgentsOverview {...rest} />
}

/**
 * The chat's subagents over its ribbon — the body of the pane's layer
 * (сверка F9): how far they have got on top, then the board, the timeline or
 * — when agents start agents — the graph, chosen once for every pane. The
 * pinned cards and the input stay in view under it; Esc and «Закрыть» are the
 * layer's own (PaneLayer).
 */
function AgentsOverview({ tabId, items, costRates }: Omit<Props, 'agentId'>): JSX.Element {
  const nodes = useMemo(() => agentNodes(items), [items])
  const running = nodes.reduce((n, node) => (node.state === 'running' ? n + 1 : n), 0)
  const chosen = useAppStore((s) => s.agentsView)
  const views = availableViews(nodes)
  const view = effectiveView(chosen, nodes)
  const now = useNow(running > 0)
  const selected = useRef<HTMLButtonElement | null>(null)
  const tablist = useRef<HTMLDivElement | null>(null)
  const opened = useRef(false)
  // Read once: the card this board was left from, when it is back from that agent's ribbon.
  const [focusId] = useState<string | undefined>(() => {
    const id = backTo.get(tabId)
    backTo.delete(tabId)
    return id !== undefined && view === 'board' && nodes.some((n) => n.id === id) ? id : undefined
  })

  // Opened, the focus is on the switch (PaneLayer leaves a focus already inside it) —
  // unless the board gives it back to a card; switched by the arrows, it follows the chosen tab.
  useEffect(() => {
    const back = !opened.current && focusId !== undefined
    if (!back && (!opened.current || tablist.current?.contains(document.activeElement))) selected.current?.focus()
    opened.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  // Opened or switched: the first working agent in view — with 10–15 of them
  // it may be well below the fold — or the main agent when none works. Not on
  // every step after that: the person may have scrolled away on purpose.
  const viewBox = useRef<HTMLDivElement | null>(null)
  const target = useRef<string | null>(null)
  target.current = focusId ?? scrollTarget(nodes)
  useEffect(() => {
    const box = viewBox.current
    if (!box) return
    const id = target.current
    const node = id === null ? undefined : [...box.querySelectorAll('[data-node-id]')].find((el) => el.getAttribute('data-node-id') === id)
    const el = node ?? box.querySelector('[data-testid="agent-graph-root"]') ?? box.firstElementChild
    el?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [view])

  const open = (id: string): void => useAppStore.getState().openAgents(tabId, id)
  const pick = (next: AgentsView): void => useAppStore.getState().setAgentsView(next)
  const progress = boardProgress(nodes, now, costRates)
  const share = (n: number): string => `${progress.total === 0 ? 0 : (n / progress.total) * 100}%`

  return (
    <div className="agents-layer" data-testid="agents-layer">
      <div className="agents-layer-bar">
        <div className="agents-progress">
          <span className="agents-layer-count" data-testid="agents-count">
            {progressText(progress, usd)}
          </span>
          {nodes.length > 0 && (
            <div
              className="agents-progress-bar"
              data-testid="agents-progress"
              role="progressbar"
              aria-label="Готово агентов"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <span className="agents-progress-part is-done" style={{ width: share(progress.done) }} />
              <span className="agents-progress-part is-problem" style={{ width: share(progress.failed + progress.stopped) }} />
              <span className="agents-progress-part is-running" style={{ width: share(progress.running) }} />
            </div>
          )}
        </div>
        <div
          ref={tablist}
          className="agents-tabs"
          role="tablist"
          aria-label="Вид"
          onKeyDown={(ev) => {
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return
            ev.preventDefault()
            const at = Math.max(0, views.indexOf(view))
            const step = ev.key === 'ArrowRight' ? 1 : views.length - 1
            pick(views[(at + step) % views.length]!)
          }}
        >
          {views.map((v) => (
            <button
              key={v}
              ref={v === view ? selected : undefined}
              type="button"
              role="tab"
              aria-selected={v === view}
              tabIndex={v === view ? 0 : -1}
              className={`agents-tab${v === view ? ' is-selected' : ''}`}
              data-testid={`agents-view-${v}`}
              title={VIEW_LABEL[v].hint}
              onClick={() => pick(v)}
            >
              {VIEW_LABEL[v].label}
            </button>
          ))}
        </div>
      </div>

      {nodes.length === 0 ? (
        <StateView
          kind="empty"
          title="В этом чате ещё не было сабагентов"
          hint="Они появятся здесь, когда главный агент их запустит."
          testId="agents-empty"
        />
      ) : (
        <div ref={viewBox} className={`agents-layer-view is-${view}`} role="tabpanel">
          {view === 'board' ? (
            <AgentBoard
              tabId={tabId}
              nodes={nodes}
              items={items}
              now={now}
              costRates={costRates}
              onOpen={open}
              {...(focusId !== undefined ? { focusId } : {})}
            />
          ) : view === 'graph' ? (
            <AgentGraph nodes={nodes} now={now} costRates={costRates} onOpen={open} />
          ) : (
            <AgentTimeline nodes={nodes} now={now} onOpen={open} />
          )}
        </div>
      )}
    </div>
  )
}
