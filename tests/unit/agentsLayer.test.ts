import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import type { CostRates, RibbonItem } from '../../src/shared/types'
import { AgentsLayer } from '../../src/renderer/components/agents/AgentsLayer'
import { AgentTimeline } from '../../src/renderer/components/agents/AgentTimeline'
import { AgentGraph } from '../../src/renderer/components/agents/AgentGraph'
import { agentNodes } from '../../src/renderer/agents/agentModel'

type Sub = Extract<RibbonItem, { kind: 'subagent' }>
const sub = (id: string, patch: Partial<Sub> = {}): Sub => ({
  kind: 'subagent',
  id,
  toolUseId: `tu-${id}`,
  name: 'Explore',
  task: `задача ${id}`,
  state: 'done',
  summary: '',
  ...patch
})
const rates: CostRates = { byModel: { 'claude-haiku-5-5': 0.000001 }, average: 0.000002 }

const render = (items: RibbonItem[], costRates: CostRates | null = rates): string =>
  renderToStaticMarkup(createElement(AgentsLayer, { tabId: 't', items, costRates }))
const count = (html: string, needle: string): number => html.split(needle).length - 1

/** Every button carries a hint, as everywhere in the app (keyboard.spec: «у каждой видимой кнопки есть подсказка»). */
const untitled = (html: string): string[] => (html.match(/<button[^>]*>/g) ?? []).filter((tag) => !/ title="[^"]+"/.test(tag))

const renderGraph = (items: RibbonItem[], costRates: CostRates | null = rates): string =>
  renderToStaticMarkup(createElement(AgentGraph, { nodes: agentNodes(items), now: Date.now(), costRates, onOpen: () => undefined }))

describe('AgentGraph', () => {
  test('три узла: «Главный агент», три agent-node, is-running, «фон», «запуск 2»', () => {
    const html = renderGraph([
      sub('a', { state: 'running', startedAt: Date.now() - 3000 }),
      sub('b', { background: true }),
      sub('c', { runs: 2 })
    ])
    expect(html).toContain('Главный агент')
    expect(count(html, 'data-testid="agent-node"')).toBe(3)
    expect(count(html, 'is-running')).toBe(1)
    expect(html).toMatch(/data-state="running"[^>]*>|class="[^"]*is-running[^"]*"[^>]*data-state="running"/)
    expect(html).toContain('фон')
    expect(html).toContain('запуск 2')
    expect(html).not.toContain('запуск 1')
    expect(untitled(html)).toEqual([])
  })

  test('title узла: тип, токены, ≈ $, вызовы', () => {
    const html = renderGraph([sub('a', { tokens: 42_100, toolCalls: 3, model: 'claude-haiku-5-5' })])
    const title = /data-testid="agent-node"[^>]*title="([^"]*)"|title="([^"]*)"[^>]*data-testid="agent-node"/.exec(html)
    const text = title?.[1] ?? title?.[2] ?? ''
    expect(text).toContain('Explore')
    expect(text).toContain('токенов')
    expect(text).toContain('≈ $0.0421')
    expect(text).toContain('3 вызова')
  })

  test('связи: у работающего ребёнка — is-live', () => {
    const html = renderGraph([sub('a', { state: 'running' }), sub('b')])
    expect(count(html, 'agent-edge is-live')).toBe(1)
    expect(count(html, 'class="agent-edge"')).toBe(1)
  })

  test('в узле — задача, слово состояния и время', () => {
    const html = renderGraph([sub('a', { durationMs: 4200 })])
    expect(html).toContain('задача a')
    expect(html).toContain('готов')
    expect(html).toContain('4,2 с')
  })
})

describe('AgentsLayer: доска', () => {
  test('у каждой кнопки есть подсказка', () => {
    expect(untitled(render([sub('a', { state: 'running', startedAt: Date.now() - 3000 }), sub('b')]))).toEqual([])
  })

  test('пустой слой — «В этом чате ещё не было сабагентов» с подсказкой', () => {
    const html = render([{ kind: 'agentText', id: 'x', text: 'привет', streaming: false }])
    expect(html).toContain('В этом чате ещё не было сабагентов')
    expect(html).toContain('Они появятся здесь, когда главный агент их запустит.')
    expect(html).not.toContain('data-testid="agent-card"')
  })

  test('по умолчанию — доска; без вложенности вкладки «Граф» нет', () => {
    const html = render([sub('a', { state: 'running' }), sub('b')])
    expect(html).toContain('data-testid="agent-board"')
    expect(html).toMatch(/role="tab"[^>]*aria-selected="true"[^>]*>Доска</)
    expect(html).toContain('>Таймлайн<')
    expect(html).not.toContain('>Граф<')
  })

  test('шапка: прогресс «Готово 3 из 7 · работают 2 · ошибка 1 · ≈ $ · время» и полоса', () => {
    const t = Date.now() - 4 * 60_000
    const html = render([
      sub('a', { state: 'running', startedAt: t }),
      sub('b', { state: 'running', startedAt: t }),
      sub('c', { startedAt: t, endedAt: t + 1000, tokens: 10_000, model: 'claude-haiku-5-5' }),
      sub('d', { startedAt: t, endedAt: t + 1000 }),
      sub('e', { startedAt: t, endedAt: t + 1000 }),
      sub('f', { state: 'failed', startedAt: t, endedAt: t + 1000 }),
      sub('g', { state: 'stopped' })
    ])
    expect(html).toContain('Готово 3 из 7 · работают 2 · ошибка 1 · остановлены 1 · ≈ $0.0100 · 4 мин')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuenow="3"')
    expect(html).toContain('aria-valuemax="7"')
  })

  test('группы по статусу, пустые скрыты; в карточке — «сейчас:», итог, «из …», токены, кнопки с именем агента', () => {
    const items: RibbonItem[] = [
      sub('a', { state: 'running', startedAt: Date.now() - 3000, tokens: 1200 }),
      {
        kind: 'tool',
        id: 't1',
        parentId: 'a',
        toolUseId: 'tu-t1',
        name: 'Read',
        target: 'src/paste.ts',
        summary: '',
        detail: '',
        state: 'done'
      },
      sub('b', { report: '## Итог\nВставка падает в onPaste.' }),
      sub('c', { parentId: 'a', background: true })
    ]
    const html = render(items)
    expect(count(html, 'data-testid="agents-group"')).toBe(2)
    expect(html).toContain('data-group="running"')
    expect(html).toContain('data-group="done"')
    expect(html).not.toContain('data-group="problem"')
    expect(html).toContain('сейчас: Read src/paste.ts')
    expect(html).toContain('>Итог<')
    expect(html).toContain('из Explore')
    expect(html).toContain('1,2k токенов')
    expect(html).toContain('aria-label="Остановить агента Explore «задача a»"')
    expect(html).toContain('aria-label="Лента агента Explore «задача b»"')
    // «Стоп» only at the working one.
    expect(count(html, 'data-testid="agent-card-stop"')).toBe(1)
    expect(count(html, 'data-testid="agent-card-open"')).toBe(3)
  })
})


describe('AgentTimeline', () => {
  const renderTimeline = (items: RibbonItem[], now: number): string =>
    renderToStaticMarkup(createElement(AgentTimeline, { nodes: agentNodes(items), now, onOpen: () => undefined }))

  test('две строки: left/width в процентах из раскладки, подписи делений', () => {
    const html = renderTimeline(
      [sub('a', { startedAt: 0, endedAt: 60_000 }), sub('b', { startedAt: 30_000, endedAt: 90_000 })],
      90_000
    )
    expect(count(html, 'data-testid="agent-row"')).toBe(2)
    expect(html).toMatch(/left:0%;width:66\.66\d*%/)
    expect(html).toMatch(/left:33\.33\d*%;width:66\.66\d*%/)
    for (const label of ['0:00', '0:30', '1:00', '1:30']) expect(html).toContain(`>${label}<`)
    expect(html).toContain('задача a')
    expect(html).not.toContain('Без отметок времени')
  })

  test('untimed: 1 — «Без отметок времени: 1»', () => {
    const html = renderTimeline([sub('a', { startedAt: 0, endedAt: 5000 }), sub('x')], 5000)
    expect(html).toContain('Без отметок времени: 1')
  })

  test('у работающей полосы класс is-open, у законченной — нет', () => {
    const html = renderTimeline(
      [sub('a', { startedAt: 0, endedAt: 5000 }), sub('b', { startedAt: 1000, state: 'running' })],
      9000
    )
    expect(count(html, 'is-open')).toBe(1)
    expect(html).toMatch(/class="agent-bar is-running is-open"/)
    expect(html).toMatch(/class="agent-bar is-done"/)
  })
})
