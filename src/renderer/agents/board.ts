import { clip, seconds } from '../../shared/format'
import type { CostRates, RibbonItem, SubagentState } from '../../shared/types'
import { estimateCost } from './cost'
import type { AgentNode } from './agentModel'

/**
 * The board of agents (вид «Доска»): the chat's subagents grouped by how they
 * are doing, with one line of progress over them. Agents are almost always
 * started in one go, side by side, so a tree of them is a fan that says
 * nothing; what a person wants to know is how many are done and what the
 * working ones are doing right now.
 */

export type BoardGroupKey = 'running' | 'done' | 'problem'

export interface BoardGroup {
  key: BoardGroupKey
  title: string
  nodes: AgentNode[]
}

const GROUP_OF: Record<SubagentState, BoardGroupKey> = {
  running: 'running',
  done: 'done',
  failed: 'problem',
  stopped: 'problem',
  unfinished: 'problem'
}

const GROUPS: Array<{ key: BoardGroupKey; title: string }> = [
  { key: 'running', title: 'Работают' },
  { key: 'done', title: 'Готовы' },
  { key: 'problem', title: 'Ошибка или остановлены' }
]

/** The agents by state, in ribbon order inside a group; an empty group is not there. */
export function boardGroups(nodes: AgentNode[]): BoardGroup[] {
  const by = new Map<BoardGroupKey, AgentNode[]>()
  for (const node of nodes) {
    const key = GROUP_OF[node.state]
    const list = by.get(key)
    if (list) list.push(node)
    else by.set(key, [node])
  }
  return GROUPS.flatMap(({ key, title }) => {
    const list = by.get(key)
    return list ? [{ key, title, nodes: list }] : []
  })
}

export interface BoardProgress {
  total: number
  done: number
  running: number
  failed: number
  /** Stopped, or left running when the session ended. */
  stopped: number
  /** The sum of what is known; null — nothing to go on. */
  cost: number | null
  /** From the first start to the last end (now, for one still at work); null — no times. */
  spanMs: number | null
}

export function boardProgress(nodes: AgentNode[], now: number, rates: CostRates | null): BoardProgress {
  const out: BoardProgress = { total: nodes.length, done: 0, running: 0, failed: 0, stopped: 0, cost: null, spanMs: null }
  let first = Infinity
  let last = -Infinity
  for (const node of nodes) {
    if (node.state === 'done') out.done++
    else if (node.state === 'running') out.running++
    else if (node.state === 'failed') out.failed++
    else out.stopped++
    const cost = estimateCost(node.tokens, node.model, rates)
    if (cost !== null) out.cost = (out.cost ?? 0) + cost
    if (node.startedAt === undefined) continue
    first = Math.min(first, node.startedAt)
    const end =
      node.state === 'running'
        ? now
        : (node.endedAt ?? (node.durationMs !== undefined ? node.startedAt + node.durationMs : node.startedAt))
    last = Math.max(last, end)
  }
  if (first !== Infinity) out.spanMs = Math.max(0, last - first)
  return out
}

/** «42 с», «4 мин», «1 ч 5 мин»: the whole board's time, to the minute from a minute on. */
export function roughDuration(ms: number): string {
  const total = Math.round(ms / 1000)
  if (total < 60) return `${total} с`
  const minutes = Math.round(total / 60)
  if (minutes < 60) return `${minutes} мин`
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
}

/** «Готово 3 из 7 · работают 2 · ошибка 1 · ≈ $0.1200 · 4 мин». */
export function progressText(p: BoardProgress, money: (n: number) => string): string {
  const parts = [`Готово ${p.done} из ${p.total}`]
  if (p.running > 0) parts.push(`работают ${p.running}`)
  if (p.failed > 0) parts.push(`ошибка ${p.failed}`)
  if (p.stopped > 0) parts.push(`остановлены ${p.stopped}`)
  if (p.cost !== null) parts.push(`≈ ${money(p.cost)}`)
  if (p.spanMs !== null && p.spanMs > 0) parts.push(roughDuration(p.spanMs))
  return parts.join(' · ')
}

export type AgentsViewKey = 'board' | 'timeline' | 'graph'

/** Agents that start agents: only then does a tree say more than the board. */
export function hasNesting(nodes: AgentNode[]): boolean {
  return nodes.some((n) => n.depth > 1)
}

/** «Доска | Таймлайн | Граф» — the graph only when agents nest. */
export function availableViews(nodes: AgentNode[]): AgentsViewKey[] {
  return hasNesting(nodes) ? ['board', 'timeline', 'graph'] : ['board', 'timeline']
}

/** The view to draw: the chosen one, or the board when the chosen one is not offered. */
export function effectiveView(chosen: AgentsViewKey, nodes: AgentNode[]): AgentsViewKey {
  return availableViews(nodes).includes(chosen) ? chosen : 'board'
}

/** A long path to its last two parts; anything else clipped. */
export function shortArg(target: string): string {
  const text = target.replace(/\s+/g, ' ').trim()
  if (text.length > 40 && /[\\/]/.test(text) && !/\s/.test(text)) {
    const parts = text.split(/[\\/]/).filter(Boolean)
    if (parts.length > 2) return `…/${parts.slice(-2).join('/')}`
  }
  return clip(text, 48)
}

/**
 * The last call each agent placed, «Read src/paste.ts», by its card id — one
 * pass over the ribbon. Only an agent's own calls: a nested agent's go to it.
 */
export function lastCalls(items: RibbonItem[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const item of items) {
    if ((item.kind !== 'tool' && item.kind !== 'toolError') || item.parentId === undefined) continue
    const arg = item.target ? shortArg(item.target) : ''
    out.set(item.parentId, arg ? `${item.name} ${arg}` : item.name)
  }
  return out
}

/** The first line of a report that has words in it, without its Markdown marks. */
export function firstLine(text: string | undefined): string {
  if (!text) return ''
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/\*\*|__|`/g, '')
      .trim()
    if (line) return clip(line, 160)
  }
  return ''
}

/**
 * The card's live line. Working: «сейчас: Read src/paste.ts» — its last call,
 * else what the CLI's progress said, else the tool's name. Finished: the first
 * line of what it wrote back. Nothing known — ''.
 */
export function nowLine(node: AgentNode, lastCall: string | undefined): string {
  if (node.state === 'running') {
    const doing = lastCall || node.summary
    return doing ? `сейчас: ${doing}` : 'сейчас: запускается'
  }
  return firstLine(node.report) || firstLine(node.summary)
}

/** «12 с» — how long it has worked, if anything is known. */
export function cardTime(ms: number | null): string {
  return ms === null ? '' : seconds(ms)
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Where an arrow key moves from card `from`. Left/Right — the previous or the
 * next card in order. Up/Down — the nearest card above or below, by the
 * cards' boxes, the one most in line first; with no boxes to go on (no
 * layout) or none in that direction — the previous or the next in order.
 * null: nowhere to go.
 */
export function neighbour(rects: Rect[], from: number, key: string): number | null {
  const n = rects.length
  if (n === 0) return null
  const prev = from > 0 ? from - 1 : null
  const next = from < n - 1 ? from + 1 : null
  if (key === 'ArrowLeft') return prev
  if (key === 'ArrowRight') return next
  if (key === 'Home') return 0
  if (key === 'End') return n - 1
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null
  const here = rects[from]!
  const down = key === 'ArrowDown'
  const cx = here.left + here.width / 2
  let best: number | null = null
  let bestScore = Infinity
  rects.forEach((r, i) => {
    if (i === from || r.height === 0) return
    const dy = down ? r.top - (here.top + here.height) : here.top - (r.top + r.height)
    if (dy < -1) return
    const score = dy * 4 + Math.abs(r.left + r.width / 2 - cx)
    if (score < bestScore) {
      bestScore = score
      best = i
    }
  })
  return best ?? (down ? next : prev)
}
