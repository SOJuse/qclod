import { describe, expect, test } from 'vitest'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { groupRows, isBlankText } from '../../src/renderer/chat/groupRows'
import type { RibbonItem } from '../../src/shared/types'

const toolUse = (id: string, name: string, input: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'assistant',
  message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] }
})
const toolResult = (id: string, content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] }
})
const delta = (index: number, text: string): unknown => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text } }
})
const start = (id: string): unknown => ({ type: 'stream_event', event: { type: 'message_start', message: { id } } })

describe('RibbonBuilder: долгая сессия', () => {
  test('поиск элемента по id не обходит всю ленту на каждую дельту', () => {
    const b = new RibbonBuilder()
    for (let i = 0; i < 40_000; i++) {
      b.apply({ type: 'assistant', message: { id: `w${i}`, content: [{ type: 'text', text: `абзац ${i}` }] } })
    }
    const started = Date.now()
    b.apply(start('s1'))
    for (let i = 0; i < 40_000; i++) b.apply(delta(0, 'слово '))
    // A scan per delta is 1.6 billion comparisons here; by id it is nothing.
    expect(Date.now() - started).toBeLessThan(2000)
    const last = b.items.at(-1)!
    expect(last.kind === 'agentText' && last.text.length).toBe(40_000 * 6)
  })

  test('карточка, ставшая ошибкой, находится по тому же id и дальше', () => {
    const b = new RibbonBuilder()
    b.apply(toolUse('t1', 'Agent', { description: 'обзор', prompt: 'p' }))
    b.apply({ ...toolUse('t2', 'Bash', { command: 'ls' }), parent_tool_use_id: 't1' })
    const changes = b.apply({ ...toolResult('t2', 'нет такой папки', { is_error: true }), parent_tool_use_id: 't1' })
    const card = b.items.find((i) => i.kind === 'toolError')!
    expect(changes).toEqual([expect.objectContaining({ kind: 'update', id: card.id })])
    expect(b.items.filter((i) => i.id === card.id)).toHaveLength(1)
    // A second result for the same call changes nothing and breaks nothing.
    expect(b.apply(toolResult('t2', 'ещё раз'))).toEqual([])
    expect(card.parentId).toBe(b.items[0]!.id)
  })
})

describe('RibbonBuilder: что приходит не по форме', () => {
  test('незнакомые и битые сообщения не роняют ленту', () => {
    const b = new RibbonBuilder()
    const junk: unknown[] = [
      null,
      undefined,
      42,
      'строка',
      [],
      {},
      { type: 'из_будущего', payload: { a: 1 } },
      { type: 'assistant' },
      { type: 'assistant', message: 'текст' },
      { type: 'assistant', message: { content: 'не массив' } },
      { type: 'assistant', message: { content: [null, 1, 'x', {}, { type: 'будущий_блок' }, { type: 'text' }, { type: 'thinking' }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use' }, { type: 'tool_use', id: 7, name: null, input: 'x' }] } },
      { type: 'user' },
      { type: 'user', message: { content: 5 } },
      { type: 'user', message: { content: [{ type: 'tool_result' }, { type: 'tool_result', tool_use_id: 'нет', content: [1, null] }] } },
      { type: 'user', message: { content: [{ type: 'image' }, { type: 'image', source: 'x' }, { type: 'text', text: 3 }] } },
      { type: 'stream_event' },
      { type: 'stream_event', event: { type: 'content_block_delta' } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 'x', delta: { type: 'text_delta', text: 9 } } },
      { type: 'stream_event', event: { type: 'message_start', message: null } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: {} } },
      { type: 'system' },
      { type: 'system', subtype: 'из_будущего' },
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'system', subtype: 'task_started' },
      { type: 'system', subtype: 'task_progress', usage: 'x' },
      { type: 'system', subtype: 'task_updated', patch: 3 },
      { type: 'system', subtype: 'task_notification', status: 'из_будущего', usage: [] },
      { type: 'result' },
      { type: 'result', user_message_uuids: 'x', num_turns: 'много' }
    ]
    for (const message of junk) expect(() => b.apply(message)).not.toThrow()
    // Only what has something to show became a row: the nameless calls' cards and the boundary.
    expect([...new Set(b.items.map((i) => i.kind))].sort()).toEqual(['compaction', 'tool'])
    expect(b.items.every((i) => typeof i.id === 'string')).toBe(true)
  })

  test('отказ без имени инструмента не начинается с двоеточия', () => {
    const b = new RibbonBuilder()
    b.apply({ type: 'permission_denied' })
    expect(b.items[0]).toMatchObject({ kind: 'notice', tone: 'error', text: 'Инструмент: отклонено' })
  })
})

describe('RibbonBuilder: находки прочёсывания', () => {
  test('размышление без текста строкой не становится', () => {
    const b = new RibbonBuilder()
    b.apply({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'text', text: 'ответ' }] }
    })
    expect(b.items.map((i) => i.kind)).toEqual(['agentText'])
  })

  test('новое сообщение потока закрывает блок, чей конец потерялся', () => {
    const b = new RibbonBuilder()
    b.apply(start('s1'))
    b.apply(delta(0, 'первое'))
    // No content_block_stop and no whole message: the next one starts at index 0 again.
    const closed = b.apply(start('s2'))
    b.apply(delta(0, 'второе'))
    expect(closed).toEqual([expect.objectContaining({ kind: 'update', patch: { streaming: false } })])
    expect(b.items.map((i) => (i.kind === 'agentText' ? i.text : ''))).toEqual(['первое', 'второе'])
  })

  test('уведомление о подагенте в одном сообщении с результатом инструмента доходит до окна', () => {
    const b = new RibbonBuilder()
    b.apply(toolUse('a1', 'Agent', { description: 'обзор', prompt: 'p', run_in_background: true }))
    b.apply({
      ...toolResult('a1', 'Async agent launched successfully.'),
      tool_use_result: { status: 'async_launched', agentId: 'ag1' }
    })
    b.apply(toolUse('t1', 'Read', { file_path: 'a.ts' }))
    const changes = b.apply({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'строка' },
          {
            type: 'text',
            text: '<task-notification><task-id>ag1</task-id><status>completed</status><summary>всё нашёл</summary></task-notification>'
          }
        ]
      }
    })
    const card = b.items[0]!
    expect(card).toMatchObject({ kind: 'subagent', state: 'done', summary: 'всё нашёл' })
    // Both the closed card and the finished call are in what the window is sent.
    expect(changes.map((c) => (c.kind === 'update' ? c.id : c.kind))).toEqual([card.id, b.items[1]!.id])
  })

  test('конец хода называет причину остановки, когда SDK её назвал', () => {
    const b = new RibbonBuilder()
    b.apply({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 30, duration_ms: 5000 })
    b.apply({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1 })
    b.apply({ type: 'result', subtype: 'success', num_turns: 1 })
    expect(b.items).toEqual([
      expect.objectContaining({ kind: 'turnEnd', failed: true, reason: 'достигнут предел шагов' }),
      expect.objectContaining({ kind: 'turnEnd', failed: true }),
      expect.objectContaining({ kind: 'turnEnd' })
    ])
    expect(b.items[1]).not.toHaveProperty('reason')
    expect(b.items[2]).not.toHaveProperty('failed')
  })
})

describe('строки ленты: текст из одних переводов строки', () => {
  const read = (id: string): RibbonItem => ({
    kind: 'tool',
    id,
    toolUseId: id,
    name: 'Read',
    target: 'a.ts',
    summary: '',
    detail: '',
    state: 'done'
  })
  const text = (id: string, value: string, streaming = false): RibbonItem => ({ kind: 'agentText', id, text: value, streaming })

  test('не строка и не разрыв серии вызовов', () => {
    const rows = groupRows([read('1'), text('2', '\n\n'), read('3'), text('4', 'итог')], () => false)
    expect(rows.map((r) => r.kind)).toEqual(['toolGroup', 'item'])
    expect(rows[0]).toMatchObject({ count: 2 })
  })

  test('пока в нём нет ни слова, его нет и в ленте; со словом — есть', () => {
    expect(isBlankText(text('1', ' \n', true))).toBe(true)
    expect(isBlankText(text('1', '\nа', true))).toBe(false)
    expect(groupRows([text('1', '\n', true)], () => false)).toEqual([])
  })
})
