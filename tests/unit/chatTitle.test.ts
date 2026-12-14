import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AUTO_TITLE_CHARS, MAX_TITLE, cleanTitle, titleFromMessage } from '@shared/chatTitle'
import { sessionRenamer } from '@main/agent/sessionTitle'
import { sanitizeId, sanitizeSessionTitle, sanitizeTabPatch } from '@main/tabs/sanitize'
import { loadTabs, saveTabs } from '@main/store/tabsStore'

describe('cleanTitle', () => {
  test('одна строка, одиночные пробелы, без управляющих символов', () => {
    expect(cleanTitle('  мой   проект \n вторая\tстрока  ')).toBe('мой проект вторая строка')
    expect(cleanTitle('a\u0000b\u0007c')).toBe('a b c')
    expect(cleanTitle(' \n\t ')).toBe('')
  })

  test('не длиннее MAX_TITLE', () => {
    expect(cleanTitle('я'.repeat(MAX_TITLE + 50))).toHaveLength(MAX_TITLE)
  })
})

describe('titleFromMessage', () => {
  test('первая строка со словами, пробелы схлопнуты', () => {
    expect(titleFromMessage('\n\n  почини   сборку  \nи ещё вот это')).toBe('почини сборку')
  })

  test('длинная строка режется до 48 знаков с многоточием', () => {
    const title = titleFromMessage('а'.repeat(120))!
    expect(title).toHaveLength(AUTO_TITLE_CHARS)
    expect(title.endsWith('…')).toBe(true)
    expect(titleFromMessage('а'.repeat(AUTO_TITLE_CHARS))).toBe('а'.repeat(AUTO_TITLE_CHARS))
  })

  test('слэш-команда и пустое сообщение чат не называют', () => {
    expect(titleFromMessage('/compact')).toBeNull()
    expect(titleFromMessage('  /model opus\nа это уже текст')).toBeNull()
    expect(titleFromMessage('')).toBeNull()
    expect(titleFromMessage(' \n \t')).toBeNull()
  })
})

describe('проверка названия и id на границе IPC', () => {
  test('sanitizeSessionTitle: чистая строка или null', () => {
    expect(sanitizeSessionTitle('  новое \n имя ')).toBe('новое имя')
    expect(sanitizeSessionTitle('')).toBeNull()
    expect(sanitizeSessionTitle('   ')).toBeNull()
    expect(sanitizeSessionTitle(42)).toBeNull()
    expect(sanitizeSessionTitle(null)).toBeNull()
    expect(sanitizeSessionTitle(['имя'])).toBeNull()
    expect(sanitizeSessionTitle('я'.repeat(MAX_TITLE))).toHaveLength(MAX_TITLE)
    expect(sanitizeSessionTitle('я'.repeat(MAX_TITLE + 1))).toBeNull()
  })

  test('sanitizeId: короткая строка, никогда не путь', () => {
    expect(sanitizeId('0b1e7c1e-3f6a-4f0e-9a51-0d2c2f1f7a10')).toBe('0b1e7c1e-3f6a-4f0e-9a51-0d2c2f1f7a10')
    expect(sanitizeId('s1')).toBe('s1')
    for (const bad of ['', '..', '.', '../x', 'a/b', 'a\\b', 'a\nb', 'a\u0000b', 'x'.repeat(201), 5, null, undefined, {}]) {
      expect(sanitizeId(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  test('tabs:update по-прежнему берёт от окна только название и настройки запуска', () => {
    expect(sanitizeTabPatch({ title: 'имя', titleCustom: true, lastSessionId: 'x' })).toEqual({ title: 'имя' })
  })
})

describe('sessionRenamer', () => {
  let profile = ''
  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'qclod-title-'))
  })
  afterEach(() => rmSync(profile, { recursive: true, force: true }))

  test('основной профиль — renameSession из SDK, с папкой проекта', async () => {
    const calls: unknown[][] = []
    const rename = sessionRenamer({ sdkRename: async (...args) => void calls.push(args) })
    await rename('s1', '  моё имя ', 'C:\\proj')
    expect(calls).toEqual([['s1', 'моё имя', { dir: 'C:\\proj' }]])
  })

  test('профиль учётки — строка custom-title дописывается в запись разговора этого профиля', async () => {
    const calls: unknown[][] = []
    const folder = join(profile, 'projects', 'C--proj')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 's1.jsonl')
    writeFileSync(file, '{"type":"user"}\n', 'utf8')

    const rename = sessionRenamer({ sdkRename: async (...args) => void calls.push(args) })
    await rename('s1', 'моё имя', 'C:\\proj', profile)

    // The SDK knows only the main profile: it is not asked.
    expect(calls).toEqual([])
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[1]!)).toEqual({ type: 'custom-title', customTitle: 'моё имя', sessionId: 's1' })
  })

  test('записи разговора ещё нет — отказ, и ничего не создаётся', async () => {
    const rename = sessionRenamer({ sdkRename: async () => undefined })
    await expect(rename('s1', 'имя', 'C:\\proj', profile)).rejects.toThrow('запись разговора не найдена')
    await expect(rename('..\\..\\x', 'имя', 'C:\\proj', profile)).rejects.toThrow()
  })

  test('пустое название не пишется никуда', async () => {
    const calls: unknown[][] = []
    const rename = sessionRenamer({ sdkRename: async (...args) => void calls.push(args) })
    await expect(rename('s1', '   ', 'C:\\proj')).rejects.toThrow()
    expect(calls).toEqual([])
  })
})

describe('tabs.json: своё название', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qclod-tabs-title-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  test('titleCustom пишется только как true и читается обратно', () => {
    saveTabs(dir, [
      { id: 'a', cwd: dir, title: 'моё', titleCustom: true, overrides: {} },
      { id: 'b', cwd: dir, title: 'само', overrides: {} }
    ])
    const stored = JSON.parse(readFileSync(join(dir, 'tabs.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(stored[0]!['titleCustom']).toBe(true)
    expect(stored[1]).not.toHaveProperty('titleCustom')
    const loaded = loadTabs(dir)
    expect(loaded[0]!.titleCustom).toBe(true)
    expect(loaded[1]!.titleCustom).toBeUndefined()
  })

  test('titleCustom не true или без названия — не своё', () => {
    writeFileSync(
      join(dir, 'tabs.json'),
      JSON.stringify([
        { id: 'a', cwd: dir, title: 'x', titleCustom: 'yes' },
        { id: 'b', cwd: dir, titleCustom: true }
      ]),
      'utf8'
    )
    const loaded = loadTabs(dir)
    expect(loaded[0]!.titleCustom).toBeUndefined()
    expect(loaded[1]!.titleCustom).toBeUndefined()
  })
})
