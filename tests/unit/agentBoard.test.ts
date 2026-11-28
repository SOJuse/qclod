import { describe, expect, test } from 'vitest'
import type { RibbonItem } from '../../src/shared/types'
import { agentNodes, type AgentNode } from '../../src/renderer/agents/agentModel'
import {
  availableViews,
  boardGroups,
  boardProgress,
  effectiveView,
  firstLine,
  lastCalls,
  neighbour,
  nowLine,
  progressText,
  roughDuration,
  shortArg
} from '../../src/renderer/agents/board'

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
const tool = (id: string, parentId: string, name: string, target: string): RibbonItem => ({
  kind: 'tool',
  id,
  parentId,
  toolUseId: `tu-${id}`,
  name,
  target,
  summary: '',
  detail: '',
  state: 'done'
})
const node = (patch: Partial<Sub> = {}): AgentNode => agentNodes([sub('x', patch)])[0]!

describe('доска: группы', () => {
  test('работают → готовы → ошибка или остановлены; пустые скрыты; порядок ленты внутри', () => {
    const nodes = agentNodes([
      sub('a'),
      sub('b', { state: 'running' }),
      sub('c', { state: 'failed' }),
      sub('d'),
      sub('e', { state: 'stopped' }),
      sub('f', { state: 'unfinished' })
    ])
    const groups = boardGroups(nodes)
    expect(groups.map((g) => [g.key, g.title, g.nodes.map((n) => n.id)])).toEqual([
      ['running', 'Работают', ['b']],
      ['done', 'Готовы', ['a', 'd']],
      ['problem', 'Ошибка или остановлены', ['c', 'e', 'f']]
    ])
    expect(boardGroups(agentNodes([sub('a'), sub('b')])).map((g) => g.key)).toEqual(['done'])
    expect(boardGroups([])).toEqual([])
  })
})

describe('доска: прогресс', () => {
  test('счёт, стоимость по известным, время от первого старта до последнего конца (сейчас — у работающего)', () => {
    const rates = { byModel: { 'claude-haiku-5-5': 0.000001 }, average: 0.000002 }
    const nodes = agentNodes([
      sub('a', { startedAt: 1000, endedAt: 61_000, tokens: 10_000, model: 'claude-haiku-5-5' }),
      sub('b', { state: 'running', startedAt: 2000, tokens: 5000 }),
      sub('c', { state: 'failed' }),
      sub('d', { state: 'stopped' })
    ])
    const p = boardProgress(nodes, 241_000, rates)
    expect(p).toMatchObject({ total: 4, done: 1, running: 1, failed: 1, stopped: 1, spanMs: 240_000 })
    expect(p.cost).toBeCloseTo(0.02)
    expect(progressText(p, (n) => `$${n.toFixed(2)}`)).toBe(
      'Готово 1 из 4 · работают 1 · ошибка 1 · остановлены 1 · ≈ $0.02 · 4 мин'
    )
  })

  test('без цен и времён — только счёт', () => {
    const p = boardProgress(agentNodes([sub('a'), sub('b')]), 0, null)
    expect(p.cost).toBeNull()
    expect(p.spanMs).toBeNull()
    expect(progressText(p, String)).toBe('Готово 2 из 2')
  })

  test('roughDuration: секунды, минуты, часы', () => {
    expect(roughDuration(42_000)).toBe('42 с')
    expect(roughDuration(4 * 60_000 + 10_000)).toBe('4 мин')
    expect(roughDuration(65 * 60_000)).toBe('1 ч 5 мин')
  })
})

describe('доска: «Граф» только при вложенности', () => {
  test('плоский список — «Доска | Таймлайн»; вложенный — и «Граф»', () => {
    const flat = agentNodes([sub('a'), sub('b')])
    const nested = agentNodes([sub('a'), sub('b', { parentId: 'a' })])
    expect(availableViews(flat)).toEqual(['board', 'timeline'])
    expect(availableViews(nested)).toEqual(['board', 'timeline', 'graph'])
  })

  test('выбранный «Граф» без вложенности даёт доску; выбор не стирается', () => {
    const flat = agentNodes([sub('a')])
    const nested = agentNodes([sub('a'), sub('b', { parentId: 'a' })])
    expect(effectiveView('graph', flat)).toBe('board')
    expect(effectiveView('graph', nested)).toBe('graph')
    expect(effectiveView('timeline', flat)).toBe('timeline')
    expect(effectiveView('board', nested)).toBe('board')
  })
})

describe('доска: строка «сейчас:»', () => {
  test('последний свой вызов агента с аргументом; вложенный агент свои вызовы держит у себя', () => {
    const calls = lastCalls([
      sub('a', { state: 'running' }),
      tool('t1', 'a', 'Read', 'src/paste.ts'),
      tool('t2', 'a', 'Bash', 'npm   test'),
      sub('b', { parentId: 'a', state: 'running' }),
      tool('t3', 'b', 'Grep', 'onPaste'),
      tool('t4', 'x', 'Read', '')
    ])
    expect(calls.get('a')).toBe('Bash npm test')
    expect(calls.get('b')).toBe('Grep onPaste')
    expect(calls.get('x')).toBe('Read')
  })

  test('работает: вызов → итог прогресса → имя инструмента → «запускается»', () => {
    expect(nowLine(node({ state: 'running', summary: 'Читает модуль' }), 'Read src/a.ts')).toBe('сейчас: Read src/a.ts')
    expect(nowLine(node({ state: 'running', summary: 'Читает модуль' }), undefined)).toBe('сейчас: Читает модуль')
    expect(nowLine(node({ state: 'running', lastTool: 'Grep' }), undefined)).toBe('сейчас: Grep')
    expect(nowLine(node({ state: 'running' }), undefined)).toBe('сейчас: запускается')
  })

  test('законченный: первая строка итога без разметки, иначе summary, иначе пусто', () => {
    expect(nowLine(node({ report: '\n## **Итог**\n- второе' }), 'Read a')).toBe('Итог')
    expect(nowLine(node({ state: 'failed', summary: 'упал на сборке' }), undefined)).toBe('упал на сборке')
    expect(nowLine(node(), undefined)).toBe('')
    expect(firstLine('  \n- `пункт` один\n')).toBe('пункт один')
  })

  test('shortArg: длинный путь — две последние части; остальное обрезано', () => {
    expect(shortArg('C:/dev/qclod/src/renderer/components/agents/AgentBoard.tsx')).toBe('…/agents/AgentBoard.tsx')
    expect(shortArg('src/paste.ts')).toBe('src/paste.ts')
    expect(shortArg('a'.repeat(100))).toHaveLength(48)
  })
})

describe('доска: стрелки', () => {
  // Two columns, three rows; the last row has one card.
  const W = 100,
    H = 50
  const at = (col: number, row: number) => ({ left: col * (W + 8), top: row * (H + 8), width: W, height: H })
  const grid = [at(0, 0), at(1, 0), at(0, 1), at(1, 1), at(0, 2)]

  test('←/→ — соседние по порядку; Home/End — края', () => {
    expect(neighbour(grid, 1, 'ArrowLeft')).toBe(0)
    expect(neighbour(grid, 1, 'ArrowRight')).toBe(2)
    expect(neighbour(grid, 0, 'ArrowLeft')).toBeNull()
    expect(neighbour(grid, 4, 'ArrowRight')).toBeNull()
    expect(neighbour(grid, 3, 'Home')).toBe(0)
    expect(neighbour(grid, 0, 'End')).toBe(4)
    expect(neighbour(grid, 0, 'a')).toBeNull()
  })

  test('↑/↓ — карточка в той же колонке рядом выше или ниже', () => {
    expect(neighbour(grid, 0, 'ArrowDown')).toBe(2)
    expect(neighbour(grid, 1, 'ArrowDown')).toBe(3)
    expect(neighbour(grid, 3, 'ArrowDown')).toBe(4)
    expect(neighbour(grid, 4, 'ArrowUp')).toBe(2)
    expect(neighbour(grid, 1, 'ArrowUp')).toBe(0)
  })

  test('без раскладки (нулевые рамки) — по порядку', () => {
    const none = grid.map(() => ({ left: 0, top: 0, width: 0, height: 0 }))
    expect(neighbour(none, 1, 'ArrowDown')).toBe(2)
    expect(neighbour(none, 1, 'ArrowUp')).toBe(0)
  })
})
