import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import {
  claudeConfigDir,
  findTranscript,
  loadTranscript,
  readTranscript,
  SUBAGENT_BUDGET
} from '../../src/main/agent/transcript'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { encodeProjectDir, resumedSession, writeTranscript } from '../fixtures/transcript.mjs'

type Message = Record<string, unknown>

const sessionId = '0f0e0d0c-0b0a-4908-8706-050403020100'
const cwd = 'C:\\Users\\u\\proj'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qclod-transcript-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function writeSession(configDir = tempDir()): { configDir: string; path: string } {
  const session = resumedSession(sessionId, cwd)
  const path = writeTranscript(configDir, cwd, sessionId, session.lines, session.subagents)
  return { configDir, path }
}

function text(message: Message): string {
  const content = (message['message'] as { content: unknown } | undefined)?.content
  if (typeof content === 'string') return content
  return (Array.isArray(content) ? (content as Message[]) : [])
    .map((b) => (typeof b['text'] === 'string' ? b['text'] : typeof b['content'] === 'string' ? b['content'] : ''))
    .join('\n')
}

function toolUses(message: Message): Message[] {
  const content = (message['message'] as { content: unknown } | undefined)?.content
  return (Array.isArray(content) ? (content as Message[]) : []).filter((b) => b['type'] === 'tool_use')
}

async function read(): Promise<Message[]> {
  const { path } = writeSession()
  return (await readTranscript(path)) as Message[]
}

describe('transcript: где лежит файл', () => {
  test('путь ищется по cwd, а при промахе — во всех папках проектов', () => {
    const { configDir, path } = writeSession()
    expect(findTranscript(sessionId, cwd, configDir)).toBe(path)

    // A long cwd gets a hashed folder name from the CLI: the name no longer
    // matches, but the file is still found by its session id.
    const projects = join(configDir, 'projects')
    const moved = join(projects, 'C--Users-u-pr-1a2b3c')
    renameSync(join(projects, encodeProjectDir(cwd)), moved)
    expect(findTranscript(sessionId, cwd, configDir)).toBe(join(moved, `${sessionId}.jsonl`))

    expect(findTranscript('11111111-1111-4111-8111-111111111111', cwd, configDir)).toBeNull()
    // An id that tries to climb out of the projects folder finds nothing.
    expect(findTranscript('..\\..\\secret', cwd, configDir)).toBeNull()
  })

  test('CLAUDE_CONFIG_DIR важнее домашней папки', () => {
    const home = 'C:\\Users\\u'
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: 'D:\\cfg' }, home)).toBe('D:\\cfg')
    expect(claudeConfigDir({}, home)).toBe(join(home, '.claude'))
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '' }, home)).toBe(join(home, '.claude'))
  })

  test('loadTranscript читает из CLAUDE_CONFIG_DIR, а не из home', async () => {
    const { configDir } = writeSession()
    const elsewhere = tempDir()
    const messages = (await loadTranscript(sessionId, cwd, { CLAUDE_CONFIG_DIR: configDir }, elsewhere)) as Message[]
    expect(text(messages[0]!)).toBe('найди, где падает вставка')
    // With the variable unset, the home folder (empty here) is where it looks.
    expect(await loadTranscript(sessionId, cwd, {}, elsewhere)).toEqual([])
  })
})

describe('transcript: что из него читается', () => {
  test('история до сжатия тоже читается, сжатие стоит между ними', async () => {
    const messages = await read()
    const main = messages.filter((m) => m['parent_tool_use_id'] === null || m['type'] === 'system')

    expect(main[0]).toMatchObject({ type: 'user', parent_tool_use_id: null })
    expect(text(main[0]!)).toBe('найди, где падает вставка')
    expect(main[0]!['origin']).toEqual({ kind: 'human' })

    const at = main.findIndex((m) => m['subtype'] === 'compact_boundary')
    expect(at).toBeGreaterThan(0)
    expect(main[at]).toEqual({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 180000, post_tokens: 20000 }
    })
    // The question and the foreground agent come before it, the summary right after.
    const before = main.slice(0, at)
    expect(before.some((m) => text(m) === 'смотрю')).toBe(true)
    expect(before.some((m) => toolUses(m).some((b) => (b['input'] as Message)['description'] === 'Обзор вставки'))).toBe(
      true
    )
    expect(main[at + 1]).toMatchObject({ type: 'user', isCompactSummary: true })
    expect(text(main[at + 1]!).startsWith('This session is being continued')).toBe(true)
    expect(text(main.at(-1)!)).toBe('жду подагентов')
  })

  test('toolUseResult доходит как tool_use_result', async () => {
    const messages = await read()
    const explore = messages.find(
      (m) => (m['tool_use_result'] as Message | undefined)?.['status'] === 'completed'
    )!
    expect(explore['tool_use_result']).toMatchObject({ totalTokens: 18000, agentType: 'Explore' })
    expect(explore).not.toHaveProperty('toolUseResult')

    const failed = messages.find((m) => text(m).includes("Agent type 'builder' not found"))!
    expect(failed['tool_use_result']).toBe(
      "Error: Agent type 'builder' not found. Available agents: general-purpose, Explore"
    )
    // A plain prompt has none.
    expect(messages[0]).not.toHaveProperty('tool_use_result')
  })

  test('шаги подагента приходят с parent_tool_use_id его вызова', async () => {
    const messages = await read()
    const callOf = (description: string): { at: number; id: string } => {
      const at = messages.findIndex((m) =>
        toolUses(m).some((b) => (b['input'] as Message)['description'] === description)
      )
      return { at, id: String(toolUses(messages[at]!)[0]!['id']) }
    }

    const explore = callOf('Обзор вставки')
    const steps = messages.filter((m) => m['parent_tool_use_id'] === explore.id)
    // Its prompt, the Read call, the Read result, the final text.
    expect(steps.map((m) => m['type'])).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(toolUses(steps[1]!)[0]).toMatchObject({ name: 'Read' })
    expect(text(steps[3]!)).toBe('Вставка падает в onPaste: пустой clipboardData.')
    // Right after the call, before the call's own result.
    expect(messages.slice(explore.at + 1, explore.at + 1 + steps.length)).toEqual(steps)
    expect(messages[explore.at + 1 + steps.length]!['tool_use_result']).toMatchObject({ status: 'completed' })

    const tests = callOf('Прогон тестов')
    const testSteps = messages.filter((m) => m['parent_tool_use_id'] === tests.id)
    expect(testSteps).toHaveLength(4)
    expect(toolUses(testSteps[1]!)[0]).toMatchObject({ name: 'Bash' })

    const long = callOf('Долгий обзор')
    expect(messages.filter((m) => m['parent_tool_use_id'] === long.id).map(text)).toEqual([
      'Долгий обзор',
      'Начинаю обзор модуля вставки.'
    ])

    // The failed one never ran, so it has no steps.
    const build = callOf('Сборка')
    expect(messages.filter((m) => m['parent_tool_use_id'] === build.id)).toEqual([])
  })

  test('agentId берётся из meta.json, если ответа на вызов нет', async () => {
    const configDir = tempDir()
    const session = resumedSession(sessionId, cwd)
    // Drop the launch receipt of «Долгий обзор»: only its meta.json still ties it to the call.
    const lines = (session.lines as Message[]).filter(
      (l) => (l['toolUseResult'] as Message | undefined)?.['description'] !== 'Долгий обзор'
    )
    const beforeNotice = lines.slice(0, lines.findIndex((l) => l['type'] === 'queue-operation'))
    const path = writeTranscript(configDir, cwd, sessionId, beforeNotice, session.subagents)
    const messages = (await readTranscript(path)) as Message[]
    const call = messages.find((m) =>
      toolUses(m).some((b) => (b['input'] as Message)['description'] === 'Долгий обзор')
    )!
    const id = String(toolUses(call)[0]!['id'])
    expect(messages.filter((m) => m['parent_tool_use_id'] === id).map(text)).toEqual([
      'Долгий обзор',
      'Начинаю обзор модуля вставки.'
    ])
  })

  test('уведомление из queued_command становится сообщением task-notification', async () => {
    const messages = await read()
    const notices = messages.filter(
      (m) => (m['origin'] as Message | undefined)?.['kind'] === 'task-notification'
    )
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ type: 'user', message: { role: 'user' } })
    expect(notices[0]!['uuid']).toEqual(expect.any(String))
    expect(text(notices[0]!)).toContain('<summary>Agent "Прогон тестов" finished</summary>')
    expect(text(notices[0]!)).toContain('<tool-use-id>toolu_01TestsRun8bQf2Lx9Kd3Vw7</tool-use-id>')
  })

  test('набранное во время работы агента приходит один раз, на своём месте', async () => {
    const messages = await read()
    const typed = messages.filter((m) => text(m) === 'и ещё глянь логи')
    expect(typed).toEqual([
      expect.objectContaining({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'и ещё глянь логи' } })
    ])
    const at = messages.indexOf(typed[0]!)
    const notice = messages.findIndex((m) => (m['origin'] as Message | undefined)?.['kind'] === 'task-notification')
    expect(at).toBeGreaterThan(notice)
    expect(text(messages[at + 1]!)).toBe('жду подагентов')
  })

  test('очередь: текст и картинка массивом, уведомление массивом, дубль в строке user', async () => {
    const configDir = tempDir()
    const base = { isSidechain: false, sessionId, cwd }
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
    const notice =
      '<task-notification>\n<task-id>a9</task-id>\n<tool-use-id>toolu_9</tool-use-id>\n' +
      '<status>completed</status>\n<summary>done</summary>\n</task-notification>'
    const queued = (uuid: string, parentUuid: string | null, prompt: unknown): Message => ({
      ...base,
      type: 'attachment',
      uuid,
      parentUuid,
      attachment: { type: 'queued_command', prompt, commandMode: 'prompt', timestamp: 'x' }
    })
    const path = writeTranscript(configDir, cwd, sessionId, [
      queued('a', null, [{ type: 'text', text: 'посмотри картинку' }, image]),
      queued('b', 'a', [{ type: 'text', text: notice }]),
      queued('c', 'b', 'повтор'),
      // Should a CLI ever write the same prompt again as the next user line, it is shown once.
      { ...base, type: 'user', uuid: 'd', parentUuid: 'c', message: { role: 'user', content: 'повтор' } }
    ])
    const messages = (await readTranscript(path)) as Message[]
    expect(messages).toEqual([
      {
        type: 'user',
        uuid: 'a',
        timestamp: 'x',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'посмотри картинку' }, image] }
      },
      // Typed by the person, so it stays their message as written; the ribbon
      // reads the notice out of it on its own.
      {
        type: 'user',
        uuid: 'b',
        timestamp: 'x',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: notice }] }
      },
      { type: 'user', uuid: 'd', parent_tool_use_id: null, message: { role: 'user', content: 'повтор' } }
    ])
  })

  test('набранное вместе с уведомлением: и пузырь, и закрытая карточка', async () => {
    const configDir = tempDir()
    const base = { isSidechain: false, sessionId, cwd }
    const notice =
      '<task-notification>\n<task-id>a9</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n' +
      '<status>completed</status>\n<summary>Agent finished</summary>\n' +
      '<usage><subagent_tokens>500</subagent_tokens><tool_uses>2</tool_uses><duration_ms>900</duration_ms></usage>\n' +
      '</task-notification>'
    const path = writeTranscript(configDir, cwd, sessionId, [
      {
        ...base,
        type: 'assistant',
        uuid: 'a',
        parentUuid: null,
        message: {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_bg', name: 'Agent', input: { description: 'Фон', run_in_background: true } }]
        }
      },
      {
        ...base,
        type: 'attachment',
        uuid: 'b',
        parentUuid: 'a',
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          timestamp: 'x',
          prompt: [
            { type: 'text', text: 'а ещё проверь сборку' },
            { type: 'text', text: notice }
          ]
        }
      }
    ])
    const b = new RibbonBuilder()
    for (const message of await readTranscript(path)) b.apply(message)

    const bubbles = b.items.filter((i) => i.kind === 'user')
    expect(bubbles).toEqual([expect.objectContaining({ kind: 'user', text: 'а ещё проверь сборку' })])
    const card = b.items.find((i) => i.kind === 'subagent')
    expect(card).toMatchObject({ kind: 'subagent', task: 'Фон', state: 'done', tokens: 500, toolCalls: 2 })
  })

  test('ветка, отрезанная перемоткой, в историю не попадает', async () => {
    const messages = await read()
    expect(messages.some((m) => text(m) === 'старый вариант')).toBe(false)
    expect(messages.some((m) => text(m) === 'смотрю')).toBe(true)
  })

  test('битая строка и служебные типы пропускаются', async () => {
    const configDir = tempDir()
    const session = resumedSession(sessionId, cwd)
    const path = writeTranscript(configDir, cwd, sessionId, session.lines, session.subagents)
    const raw = readFileSync(path, 'utf8').split('\n')
    raw.splice(3, 0, '{"type":"user","message":{"role":"user","content":"оборвано')
    writeFileSync(path, raw.join('\n'))

    const messages = (await readTranscript(path)) as Message[]
    expect(text(messages[0]!)).toBe('найди, где падает вставка')
    const types = new Set(messages.map((m) => m['type']))
    expect([...types].sort()).toEqual(['assistant', 'system', 'user'])
    // Every system line left is the compaction; turn_duration and the like never get through.
    expect(messages.filter((m) => m['type'] === 'system').map((m) => m['subtype'])).toEqual(['compact_boundary'])
    expect(messages.some((m) => text(m) === 'оборвано')).toBe(false)
  })

  test('прочие system-строки и вложения пропускаются', async () => {
    const configDir = tempDir()
    const base = { isSidechain: false, sessionId, cwd }
    const path = writeTranscript(configDir, cwd, sessionId, [
      { ...base, type: 'user', uuid: 'a', parentUuid: null, message: { role: 'user', content: 'привет' } },
      { ...base, type: 'system', subtype: 'turn_duration', uuid: 'b', parentUuid: 'a', durationMs: 5 },
      { ...base, type: 'attachment', uuid: 'c', parentUuid: 'b', attachment: { type: 'date', date: 'x' } },
      {
        ...base,
        type: 'attachment',
        uuid: 'd',
        parentUuid: 'c',
        attachment: { type: 'queued_command', prompt: 'ещё вопрос', commandMode: 'prompt' }
      },
      {
        ...base,
        type: 'user',
        uuid: 'e',
        parentUuid: 'd',
        isMeta: true,
        message: { role: 'user', content: 'скрытое' }
      },
      { type: 'ai-title', aiTitle: 'x', sessionId },
      { type: 'mode', mode: 'normal', sessionId }
    ])
    const messages = (await readTranscript(path)) as Message[]
    expect(messages).toEqual([
      { type: 'user', uuid: 'a', parent_tool_use_id: null, message: { role: 'user', content: 'привет' } },
      // A prompt typed mid-turn is the person's own message, not a service line.
      { type: 'user', uuid: 'd', parent_tool_use_id: null, message: { role: 'user', content: 'ещё вопрос' } },
      {
        type: 'user',
        uuid: 'e',
        parent_tool_use_id: null,
        isMeta: true,
        message: { role: 'user', content: 'скрытое' }
      }
    ])
  })

  test('чтение не меняет файл', async () => {
    const { configDir, path } = writeSession()
    const subagent = join(configDir, 'projects', encodeProjectDir(cwd), sessionId, 'subagents')
    const files = [path, join(subagent, 'agent-a1c4e7b2d9f0a3b56.jsonl')]
    const before = files.map((f) => ({ body: readFileSync(f, 'utf8'), mtime: statSync(f).mtimeMs }))

    await readTranscript(path)
    await loadTranscript(sessionId, cwd, { CLAUDE_CONFIG_DIR: configDir }, configDir)

    const after = files.map((f) => ({ body: readFileSync(f, 'utf8'), mtime: statSync(f).mtimeMs }))
    expect(after).toEqual(before)
  })

  test('нет файла — пустой список, без исключения', async () => {
    const configDir = tempDir()
    await expect(loadTranscript(sessionId, cwd, { CLAUDE_CONFIG_DIR: configDir }, configDir)).resolves.toEqual([])
    // A folder where the file should be is unreadable as a file: still empty.
    mkdirSync(join(configDir, 'projects', encodeProjectDir(cwd), `${sessionId}.jsonl`), { recursive: true })
    await expect(loadTranscript(sessionId, cwd, { CLAUDE_CONFIG_DIR: configDir }, configDir)).resolves.toEqual([])
    await expect(readTranscript(join(configDir, 'нет.jsonl'))).rejects.toThrow()
  })
})

describe('transcript: время и вложенные агенты (этап 4)', () => {
  const T = (n: number): string => new Date(Date.parse('2026-11-09T10:00:00.000Z') + n * 1000).toISOString()
  const base = { isSidechain: false, userType: 'external', cwd, sessionId }
  const call = (uuid: string, parent: string | null, id: string, n: number): Message => ({
    ...base,
    type: 'assistant',
    uuid,
    parentUuid: parent,
    timestamp: T(n),
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { description: id } }] }
  })
  const reply = (uuid: string, parent: string, id: string, agentId: string, n: number): Message => ({
    ...base,
    type: 'user',
    uuid,
    parentUuid: parent,
    timestamp: T(n),
    toolUseResult: { status: 'completed', agentId },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }
  })
  const say = (uuid: string, parent: string | null, content: string, n: number, role = 'assistant'): Message => ({
    ...base,
    type: role,
    uuid,
    parentUuid: parent,
    timestamp: T(n),
    message: { role, content: [{ type: 'text', text: content }] }
  })

  function nested(loop = false): string {
    const configDir = tempDir()
    const main = [
      say('m1', null, 'начали', 1, 'user'),
      call('m2', 'm1', 'toolu_outer', 2),
      reply('m3', 'm2', 'toolu_outer', 'aaa', 3),
      say('m4', 'm3', 'готово', 4)
    ]
    const outer = [
      say('o1', null, 'внешний: промпт', 5, 'user'),
      call('o2', 'o1', 'toolu_inner', 6),
      reply('o3', 'o2', 'toolu_inner', 'bbb', 7),
      say('o4', 'o3', 'внешний: итог', 8)
    ]
    const inner = [
      say('i1', null, 'внутренний: промпт', 9, 'user'),
      ...(loop ? [call('i2', 'i1', 'toolu_loop', 10), reply('i3', 'i2', 'toolu_loop', 'aaa', 11)] : []),
      say('i4', loop ? 'i3' : 'i1', 'внутренний: итог', 12)
    ]
    const meta = (toolUseId: string): Message => ({ agentType: 'general-purpose', toolUseId })
    return writeTranscript(configDir, cwd, sessionId, main, {
      aaa: { meta: meta('toolu_outer'), lines: outer.map((l) => ({ ...l, isSidechain: true, agentId: 'aaa' })) },
      bbb: { meta: meta('toolu_inner'), lines: inner.map((l) => ({ ...l, isSidechain: true, agentId: 'bbb' })) }
    })
  }

  test('сообщения несут timestamp строки', async () => {
    const messages = (await readTranscript(nested())) as Message[]
    expect(messages[0]!['timestamp']).toBe(T(1))
    expect(messages.map((m) => m['timestamp']).filter(Boolean)).toHaveLength(messages.length)
    // Subagent steps keep their own times.
    expect(messages.find((m) => text(m) === 'внешний: итог')!['timestamp']).toBe(T(8))
  })

  test('timestamp у queued_command берётся из строки', async () => {
    const configDir = tempDir()
    const path = writeTranscript(configDir, cwd, sessionId, [
      say('m1', null, 'привет', 1, 'user'),
      {
        ...base,
        type: 'attachment',
        uuid: 'q1',
        parentUuid: 'm1',
        timestamp: T(5),
        attachment: { type: 'queued_command', prompt: 'ещё', commandMode: 'prompt' }
      },
      say('m3', 'q1', 'ага', 6)
    ])
    const messages = (await readTranscript(path)) as Message[]
    expect(messages.find((m) => text(m) === 'ещё')!['timestamp']).toBe(T(5))
  })

  test('вложенный агент второго уровня раскрыт под своим вызовом с его parent_tool_use_id', async () => {
    const messages = (await readTranscript(nested())) as Message[]
    expect(messages.map((m) => [m['parent_tool_use_id'], text(m)])).toEqual([
      [null, 'начали'],
      [null, ''],
      ['toolu_outer', 'внешний: промпт'],
      ['toolu_outer', ''],
      ['toolu_inner', 'внутренний: промпт'],
      ['toolu_inner', 'внутренний: итог'],
      ['toolu_outer', 'ok'],
      ['toolu_outer', 'внешний: итог'],
      [null, 'ok'],
      [null, 'готово']
    ])
  })

  test('agentId с косой (прямой или обратной) не выводит чтение из папки subagents', async () => {
    const configDir = tempDir()
    const main = [
      say('m1', null, 'начали', 1, 'user'),
      call('m2', 'm1', 'toolu_back', 2),
      reply('m3', 'm2', 'toolu_back', 'x\\..\\..\\evil', 3),
      call('m4', 'm3', 'toolu_fwd', 4),
      reply('m5', 'm4', 'toolu_fwd', 'x/../../evil', 5)
    ]
    // A real agent makes the subagents folder exist.
    const path = writeTranscript(configDir, cwd, sessionId, main, {
      aaa: { meta: { agentType: 'Explore', toolUseId: 'toolu_other' }, lines: [] }
    })
    const evil = join(configDir, 'projects', encodeProjectDir(cwd), sessionId, 'evil.jsonl')
    writeFileSync(evil, JSON.stringify(say('e1', null, 'чужой файл', 9, 'user')) + '\n')
    const messages = (await readTranscript(path)) as Message[]
    expect(messages.some((m) => text(m) === 'чужой файл')).toBe(false)
  })

  // Mac 1.0.4–1.0.5: a chat with 3 ГБ of subagent files filled main's heap and
  // took the whole app down on every start. Their steps are read within a budget,
  // the newest first; the calls and their results stay either way.
  describe('бюджет чтения субагентов', () => {
    const padded = (agentId: string, label: string, bytes: number): Message[] => [
      { ...say(`${agentId}-1`, null, `${label}: промпт`, 20, 'user'), isSidechain: true, agentId },
      { ...say(`${agentId}-2`, `${agentId}-1`, `${label}: итог ${'x'.repeat(bytes)}`, 21), isSidechain: true, agentId }
    ]
    function three(sizes: [number, number, number]): string {
      const configDir = tempDir()
      const main = [
        say('m1', null, 'начали', 1, 'user'),
        call('m2', 'm1', 'toolu_old', 2),
        reply('m3', 'm2', 'toolu_old', 'old', 3),
        call('m4', 'm3', 'toolu_mid', 4),
        reply('m5', 'm4', 'toolu_mid', 'mid', 5),
        call('m6', 'm5', 'toolu_new', 6),
        reply('m7', 'm6', 'toolu_new', 'new', 7),
        say('m8', 'm7', 'готово', 8)
      ]
      const meta = (toolUseId: string): Message => ({ agentType: 'general-purpose', toolUseId })
      return writeTranscript(configDir, cwd, sessionId, main, {
        old: { meta: meta('toolu_old'), lines: padded('old', 'старый', sizes[0]) },
        mid: { meta: meta('toolu_mid'), lines: padded('mid', 'средний', sizes[1]) },
        new: { meta: meta('toolu_new'), lines: padded('new', 'новый', sizes[2]) }
      })
    }
    const shown = (messages: Message[], label: string): boolean =>
      messages.some((m) => text(m) === `${label}: промпт`)

    test('сверх общего бюджета читаются самые новые агенты, старые — нет', async () => {
      const messages = (await readTranscript(three([5000, 5000, 5000]), {
        subagentBytes: 12_000,
        subagentFileBytes: 1_000_000
      })) as Message[]
      expect(shown(messages, 'новый')).toBe(true)
      expect(shown(messages, 'средний')).toBe(true)
      expect(shown(messages, 'старый')).toBe(false)
      // The conversation itself is whole: every call and its result.
      expect(messages.filter((m) => toolUses(m).length > 0)).toHaveLength(3)
      expect(messages.map(text)).toContain('готово')
    })

    test('файл агента больше своего предела пропускается, остальные читаются', async () => {
      const messages = (await readTranscript(three([100, 50_000, 100]), {
        subagentBytes: 1_000_000,
        subagentFileBytes: 10_000
      })) as Message[]
      expect(shown(messages, 'средний')).toBe(false)
      expect(shown(messages, 'старый')).toBe(true)
      expect(shown(messages, 'новый')).toBe(true)
    })

    test('вложенные агенты тратят тот же бюджет', async () => {
      const path = nested()
      const all = (await readTranscript(path)) as Message[]
      expect(all.some((m) => text(m) === 'внутренний: промпт')).toBe(true)
      const outerSize = statSync(
        join(path.slice(0, -'.jsonl'.length), 'subagents', 'agent-aaa.jsonl')
      ).size
      const messages = (await readTranscript(path, {
        subagentBytes: outerSize,
        subagentFileBytes: 1_000_000
      })) as Message[]
      expect(messages.some((m) => text(m) === 'внешний: промпт')).toBe(true)
      expect(messages.some((m) => text(m) === 'внутренний: промпт')).toBe(false)
    })

    test('по умолчанию бюджет задан и не безграничен', () => {
      expect(SUBAGENT_BUDGET.subagentBytes).toBeGreaterThan(0)
      expect(SUBAGENT_BUDGET.subagentBytes).toBeLessThanOrEqual(256 * 1024 * 1024)
      expect(SUBAGENT_BUDGET.subagentFileBytes).toBeLessThanOrEqual(SUBAGENT_BUDGET.subagentBytes)
    })
  })

  test('цикл agentId не зацикливает чтение', async () => {
    const messages = (await readTranscript(nested(true))) as Message[]
    // The inner agent «calls» the outer one again: that call is kept as a
    // line, but the outer agent is not opened a second time.
    expect(messages.filter((m) => text(m) === 'внешний: промпт')).toHaveLength(1)
    expect(messages.filter((m) => text(m) === 'внутренний: итог')).toHaveLength(1)
  })
})
