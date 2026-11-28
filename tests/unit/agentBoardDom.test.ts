// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentsLayer } from '../../src/renderer/components/agents/AgentsLayer'
import { PaneLayer } from '../../src/renderer/components/PaneLayer'
import { useAppStore } from '../../src/renderer/state/useAppStore'
import type { RibbonItem, SubagentStopResult } from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Sub = Extract<RibbonItem, { kind: 'subagent' }>
const sub = (id: string, patch: Partial<Sub> = {}): Sub => ({
  kind: 'subagent',
  id,
  toolUseId: `tu-${id}`,
  name: 'Explore',
  task: `задача ${id}`,
  state: 'done',
  summary: '',
  taskId: `task-${id}`,
  ...patch
})

/** Seven agents: two at work, three done, one failed, one stopped. */
const SEVEN: RibbonItem[] = [
  sub('a', { state: 'running', startedAt: Date.now() - 5000 }),
  sub('b'),
  sub('c', { state: 'running', startedAt: Date.now() - 2000 }),
  sub('d'),
  sub('e', { state: 'failed', summary: 'упал' }),
  sub('f'),
  sub('g', { state: 'stopped' })
]

let host: HTMLDivElement
let root: Root
const initial = useAppStore.getState()

beforeEach(() => {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Element.prototype.scrollIntoView ??= function (): void {}
  useAppStore.setState(initial, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  delete (window as { qclod?: unknown }).qclod
  useAppStore.setState(initial, true)
})

const q = <T extends HTMLElement = HTMLElement>(sel: string): T => host.querySelector<T>(sel)!
const card = (id: string): HTMLElement => q(`[data-testid="agent-card"][data-node-id="${id}"]`)
const press = (el: HTMLElement, key: string): void =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })

/** The layer as ChatPane draws it: the agent's ribbon once the store names one. */
function Pane({ items }: { items: RibbonItem[] }): JSX.Element {
  const layer = useAppStore((s) => s.layerByTab['t'])
  return createElement(PaneLayer, {
    title: 'Агенты',
    onClose: () => useAppStore.getState().closeAgents('t'),
    children: createElement(AgentsLayer, {
      tabId: 't',
      items,
      costRates: null,
      ...(layer?.kind === 'agents' && layer.agentId !== undefined ? { agentId: layer.agentId } : {})
    })
  })
}
const render = (items: RibbonItem[] = SEVEN): void => act(() => root.render(createElement(Pane, { items })))

describe('Доска агентов', () => {
  test('семь агентов: три группы, карточки по статусу, прогресс', () => {
    render()
    const groups = [...host.querySelectorAll('[data-testid="agents-group"]')].map((g) => [
      g.getAttribute('data-group'),
      g.querySelectorAll('[data-testid="agent-card"]').length
    ])
    expect(groups).toEqual([
      ['running', 2],
      ['done', 3],
      ['problem', 2]
    ])
    expect(q('[data-testid="agents-count"]').textContent).toMatch(/^Готово 3 из 7 · работают 2 · ошибка 1 · остановлены 1/)
  })

  test('клик по карточке и «Лента» открывают ленту агента; «Все агенты» — фокус снова на его карточке', () => {
    render()
    act(() => card('d').click())
    expect(useAppStore.getState().layerByTab['t']).toEqual({ kind: 'agents', agentId: 'd' })
    expect(q('[data-testid="agent-view"]').textContent).toContain('задача d')

    act(() => q<HTMLButtonElement>('.agent-back').click())
    expect(host.querySelector('[data-testid="agent-board"]')).not.toBeNull()
    expect(document.activeElement).toBe(card('d'))

    act(() => card('b').querySelector<HTMLButtonElement>('[data-testid="agent-card-open"]')!.click())
    expect(useAppStore.getState().layerByTab['t']).toEqual({ kind: 'agents', agentId: 'b' })
  })

  test('стрелки ходят по карточкам, Enter открывает ленту; Tab попадает на одну карточку', () => {
    render()
    const cards = [...host.querySelectorAll<HTMLElement>('[data-testid="agent-card"]')]
    expect(cards.filter((c) => c.tabIndex === 0)).toHaveLength(1)
    act(() => cards[0]!.focus())
    press(cards[0]!, 'ArrowRight')
    expect(document.activeElement).toBe(cards[1])
    expect(cards[1]!.tabIndex).toBe(0)
    expect(cards[0]!.tabIndex).toBe(-1)
    press(cards[1]!, 'End')
    expect(document.activeElement).toBe(cards[6])
    press(cards[6]!, 'ArrowLeft')
    expect(document.activeElement).toBe(cards[5])
    press(cards[5]!, 'Enter')
    expect(useAppStore.getState().layerByTab['t']).toEqual({ kind: 'agents', agentId: cards[5]!.getAttribute('data-node-id') })
  })

  test('Esc закрывает слой и с карточки', () => {
    useAppStore.getState().openAgents('t')
    render()
    act(() => card('a').focus())
    press(card('a'), 'Escape')
    expect(useAppStore.getState().layerByTab['t']).toBeNull()
  })

  test('«Стоп»: «Останавливаю…», пока агент работает; отказ — словами, кнопка снова активна', async () => {
    let answer: SubagentStopResult = 'stopping'
    const stopSubagent = vi.fn(async () => answer)
    ;(window as { qclod?: unknown }).qclod = { stopSubagent }
    render()
    const stop = (): HTMLButtonElement => card('a').querySelector<HTMLButtonElement>('[data-testid="agent-card-stop"]')!
    expect(card('b').querySelector('[data-testid="agent-card-stop"]')).toBeNull()
    expect(stop().getAttribute('aria-label')).toBe('Остановить агента Explore «задача a»')
    await act(async () => stop().click())
    expect(stopSubagent).toHaveBeenCalledWith('t', 'a')
    expect(stop().disabled).toBe(true)
    expect(stop().textContent).toContain('Останавливаю…')
    // The click on «Стоп» does not open the ribbon.
    expect(useAppStore.getState().layerByTab['t'] ?? null).toBeNull()

    // The card stops running: the button is gone with it.
    render(SEVEN.map((i) => (i.id === 'a' ? { ...i, state: 'stopped' } : i)) as RibbonItem[])
    expect(card('a').querySelector('[data-testid="agent-card-stop"]')).toBeNull()
    expect(card('a').closest('[data-testid="agents-group"]')!.getAttribute('data-group')).toBe('problem')

    answer = 'failed'
    await act(async () => card('c').querySelector<HTMLButtonElement>('[data-testid="agent-card-stop"]')!.click())
    expect(card('c').querySelector<HTMLButtonElement>('[data-testid="agent-card-stop"]')!.disabled).toBe(false)
    expect(card('c').querySelector('[data-testid="agent-stop-error"]')!.textContent).toBe('Не удалось остановить')
  })

  test('«Граф» — только при вложенности; выбранный «Граф» без неё показывает доску', () => {
    useAppStore.getState().setAgentsView('graph')
    render()
    expect(host.querySelector('[data-testid="agents-view-graph"]')).toBeNull()
    expect(host.querySelector('[data-testid="agent-board"]')).not.toBeNull()
    render([...SEVEN, sub('h', { parentId: 'a' })])
    expect(host.querySelector('[data-testid="agent-graph"]')).not.toBeNull()
    expect(q('[data-testid="agents-view-graph"]').getAttribute('aria-selected')).toBe('true')
    expect(host.querySelector('[data-testid="agent-card"]')).toBeNull()
  })
})
