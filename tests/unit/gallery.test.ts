import { beforeAll, describe, expect, test } from 'vitest'
import { createFakeSdk } from '../fixtures/fake-sdk/index.mjs'
import { GALLERY_ASKS, GALLERY_SCRIPT, GALLERY_TOOLS } from '../fixtures/gallery.mjs'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { attachmentsOf } from '../../src/shared/attachments'
import { groupRows } from '../../src/renderer/chat/groupRows'
import { toolView } from '../../src/shared/toolView'
import { parseMarkdown } from '../../src/renderer/markdown/parse'
import type { RibbonItem, TodoItem } from '../../src/shared/types'

/**
 * The gallery played through the ribbon the way a session plays it: every
 * message into RibbonBuilder, the cards opened and answered where
 * AgentSession opens and answers them. It guards the fixture, not the
 * drawing: a row kind the script stops producing fails here.
 */

type Message = Record<string, unknown>

interface Played {
  items: RibbonItem[]
  messages: Message[]
  todo: TodoItem[] | null
}

async function play(): Promise<Played> {
  const builder = new RibbonBuilder()
  const messages: Message[] = []
  const driver = createFakeSdk({
    ...GALLERY_SCRIPT,
    canUseTool: async (name: string, input: Record<string, unknown>, options: { toolUseID: string }) => {
      const id = options.toolUseID
      if (name === 'AskUserQuestion') {
        const answers = { [GALLERY_ASKS.question]: GALLERY_ASKS.options[1]! }
        builder.answerQuestion(id, answers)
        return { behavior: 'allow' as const, updatedInput: { ...input, answers } }
      }
      if (name === 'ExitPlanMode') {
        builder.addPlan(id, String(input['plan']))
        builder.resolvePlan(id, 'approved')
        return { behavior: 'allow' as const, updatedInput: input }
      }
      builder.addPermission(id, name, String(input['command'] ?? ''))
      if (input['command'] === GALLERY_ASKS.deny.input.command) {
        builder.resolvePermission(id, 'denied', { reason: 'не сейчас' })
        return { behavior: 'deny' as const, message: 'не сейчас' }
      }
      builder.resolvePermission(id, 'allowed', { scope: 'once' })
      return { behavior: 'allow' as const, updatedInput: input }
    }
  })

  let results = 0
  for await (const message of driver.messages as AsyncIterable<Message>) {
    messages.push(message)
    builder.apply(message)
    // The background agent's notice comes after the first turn's result:
    // the second message is sent only once its card has closed.
    if (message['type'] === 'result' && ++results === 2) break
    const noticed = message['type'] === 'system' && message['subtype'] === 'task_notification'
    if (results === 1 && noticed) driver.send({ text: 'ещё', attachments: [] })
  }
  await driver.dispose()
  return { items: builder.items, messages, todo: builder.todo }
}

describe('галерея отрисовки', () => {
  let played: Played
  beforeAll(async () => {
    played = await play()
  }, 20000)

  const of = <K extends RibbonItem['kind']>(kind: K): Array<Extract<RibbonItem, { kind: K }>> =>
    played.items.filter((item): item is Extract<RibbonItem, { kind: K }> => item.kind === kind)

  test('в ленте есть каждый вид строки', () => {
    const kinds = new Set(played.items.map((item) => item.kind))
    for (const kind of [
      'user', 'agentText', 'thinking', 'tool', 'toolError', 'subagent',
      'permission', 'plan', 'question', 'compaction', 'notice', 'turnEnd'
    ]) {
      expect(kinds, kind).toContain(kind)
    }
  })

  test('каждый инструмент из списка вызван, и у каждого вызова есть что показать', () => {
    const calls = [...of('tool'), ...of('toolError')]
    const names = new Set(calls.map((call) => call.name))
    for (const name of GALLERY_TOOLS) expect(names, name).toContain(name)
    for (const call of calls) expect(() => toolView(call), call.name).not.toThrow()
    expect(of('tool').every((call) => call.state === 'done')).toBe(true)
  })

  test('ошибки есть у команды, правки, чтения, поиска, MCP и незнакомого инструмента', () => {
    const failed = new Set(of('toolError').map((call) => call.name))
    for (const name of ['Bash', 'Edit', 'Read', 'Grep', 'mcp__github__create_issue', 'FutureTool']) {
      expect(failed, name).toContain(name)
    }
  })

  test('сообщение человека несёт картинку', () => {
    const [first] = of('user')
    expect(first!.attachments).toHaveLength(1)
    expect(first!.attachments[0]).toMatchObject({ kind: 'image', mediaType: 'image/png' })
  })

  test('размышления есть и потоком, и целиком', () => {
    const top = of('thinking').filter((item) => item.parentId === undefined)
    expect(top.length).toBeGreaterThanOrEqual(3)
    expect(top.every((item) => item.done && item.text !== '')).toBe(true)
    expect(top.some((item) => item.durationMs >= 1000)).toBe(true)
  })

  test('подряд идущие вызовы складываются в группы: чтение, команды с ошибкой, поиск, правки', () => {
    const top = played.items.filter((item) => item.parentId === undefined)
    const groups = groupRows(top, () => false).filter((row) => row.kind === 'toolGroup')
    const byCategory = new Map(groups.map((group) => [group.kind === 'toolGroup' ? group.category : '', group]))
    for (const category of ['read', 'command', 'edit']) expect([...byCategory.keys()], category).toContain(category)
    const commands = byCategory.get('command')
    expect(commands && commands.kind === 'toolGroup' ? commands.errors : 0).toBe(1)
    const reads = byCategory.get('read')
    expect(reads && reads.kind === 'toolGroup' ? reads.count : 0).toBe(3)
  })

  test('у подагента свои шаги, вложенный подагент и отчёт; фоновый закончил', () => {
    const agents = of('subagent')
    expect(agents).toHaveLength(3)
    const outer = agents.find((agent) => agent.task === 'Обзор авторизации')!
    expect(outer).toMatchObject({ name: 'Explore', state: 'done', tokens: 15400, toolCalls: 4 })
    expect(outer.report).toContain('## Отчёт')
    const steps = played.items.filter((item) => item.parentId === outer.id)
    expect(new Set(steps.map((step) => step.kind))).toEqual(new Set(['thinking', 'agentText', 'tool', 'toolError', 'subagent']))
    const inner = agents.find((agent) => agent.parentId === outer.id)!
    expect(inner.state).toBe('done')
    expect(played.items.some((item) => item.parentId === inner.id && item.kind === 'tool')).toBe(true)
    const background = agents.find((agent) => agent.background === true)!
    expect(background).toMatchObject({ state: 'done', summary: 'Сборка прошла: 0 ошибок, 2 предупреждения.' })
  })

  test('карточки отвечены: разрешение дано и отклонено, вопрос, план', () => {
    expect(of('permission').map((item) => item.state)).toEqual(['allowed', 'denied'])
    expect(of('question')[0]!.answers).toEqual({ [GALLERY_ASKS.question]: GALLERY_ASKS.options[1] })
    expect(of('plan')[0]).toMatchObject({ state: 'approved', text: GALLERY_ASKS.plan })
  })

  test('есть вложение от агента, список дел, сжатие с пересказом и заметки двух тонов', () => {
    const sent = of('tool').find((call) => call.name === 'SendUserFile')!
    const set = attachmentsOf(sent)
    expect(set?.files.map((file) => file.name)).toEqual(['report.md', 'auth.ts'])
    expect(set?.images).toHaveLength(1)

    expect(played.todo?.map((todo) => todo.status)).toEqual(['completed', 'in_progress', 'pending'])

    const [compaction] = of('compaction')
    expect(compaction).toMatchObject({ trigger: 'auto', freedTokens: 127000 })
    expect(compaction!.summary).toContain('Причина найдена')

    const notices = of('notice')
    expect(notices.some((notice) => notice.tone === 'info' && notice.action === 'terminal')).toBe(true)
    expect(notices.some((notice) => notice.tone === 'info' && notice.text.includes('/galery'))).toBe(true)
    expect(notices.some((notice) => notice.tone === 'error' && notice.text.includes('не сейчас'))).toBe(true)
  })

  test('второй ход упирается в лимит, а первый закончен как обычно', () => {
    const rejected = played.messages.filter(
      (m) => m['type'] === 'rate_limit_event' && (m['rate_limit_info'] as Message | undefined)?.['status'] === 'rejected'
    )
    expect(rejected).toHaveLength(1)
    const ends = of('turnEnd')
    expect(ends).toHaveLength(2)
    expect(ends[0]!.failed).toBeUndefined()
    expect(ends[1]!.failed).toBe(true)
  })

  test('неизвестный тип сообщения прошёл молча, ничего не оставив в ленте', () => {
    expect(played.messages.some((m) => m['type'] === 'future_event')).toBe(true)
    expect(played.items.every((item) => typeof item.kind === 'string' && item.id !== '')).toBe(true)
  })

  test('ничего не осталось открытым: ни потока, ни вызова', () => {
    expect(of('agentText').every((item) => !item.streaming)).toBe(true)
    expect(of('agentText').every((item) => item.text.trim() !== '')).toBe(true)
    expect(of('subagent').every((item) => item.state !== 'running')).toBe(true)
  })

  test('разметка галереи разбирается и содержит каждый вид блока', () => {
    const kinds = new Set<string>()
    const languages = new Set<string>()
    for (const item of of('agentText')) {
      for (const block of parseMarkdown(item.text)) {
        kinds.add(block.kind)
        if (block.kind === 'code') languages.add(block.language)
      }
    }
    for (const kind of ['paragraph', 'heading', 'code', 'list', 'quote', 'rule', 'table']) {
      expect(kinds, kind).toContain(kind)
    }
    for (const language of ['ts', 'python', 'bash', 'css', 'html', 'json', 'sql', 'rust', '']) {
      expect(languages, language || 'без языка').toContain(language)
    }
  })
})
