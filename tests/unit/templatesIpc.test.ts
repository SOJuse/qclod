import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  BrowserWindow: class {}
}))

import { registerTemplatesIpc } from '@main/templatesIpc'
import { TemplateLibrary } from '@main/store/templatesStore'
import { sanitizeTemplateDraft } from '@main/tabs/sanitize'
import { CHANNELS } from '@shared/channels'
import type { PromptTemplate } from '@shared/types'

let dir: string
const sent: Array<[string, unknown]> = []

function call(channel: string, ...args: unknown[]): Promise<unknown> {
  return Promise.resolve(handlers.get(channel)!({}, ...args))
}

beforeEach(() => {
  handlers.clear()
  sent.length = 0
  dir = mkdtempSync(join(tmpdir(), 'qclod-templates-ipc-'))
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel: string, payload: unknown) => sent.push([channel, payload]) }
  }
  registerTemplatesIpc({
    library: new TemplateLibrary(dir),
    getWindow: () => win as unknown as Electron.BrowserWindow
  })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('templates IPC', () => {
  test('не-строка в templatesDelete → false', async () => {
    expect(await call(CHANNELS.templatesDelete, 42)).toBe(false)
    expect(await call(CHANNELS.templatesDelete, { id: 'x' })).toBe(false)
    expect(await call(CHANNELS.templatesDelete, 'нет-такого')).toBe(false)
  })

  test('templatesSave({ body: "" }) → null', async () => {
    expect(await call(CHANNELS.templatesSave, { body: '' })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { title: 'x', body: '   ' })).toBeNull()
    expect(await call(CHANNELS.templatesSave, 'строка')).toBeNull()
    expect(sent).toEqual([])
  })

  test('templatesSaveMany с 60 записями сохраняет 50', async () => {
    const drafts = Array.from({ length: 60 }, (_v, i) => ({ title: `t${i}`, body: `b${i}`, origin: 'harvest' }))
    expect(await call(CHANNELS.templatesSaveMany, drafts)).toBe(50)
    expect(((await call(CHANNELS.templatesList)) as PromptTemplate[]).length).toBe(50)
    expect(await call(CHANNELS.templatesSaveMany, { 0: drafts[0] })).toBe(0)
    // A bad draft among good ones is skipped alone.
    expect(await call(CHANNELS.templatesSaveMany, [{ body: '' }, { title: 'ок', body: 'текст' }])).toBe(1)
  })

  test('после сохранения окно получило templates:changed со списком', async () => {
    const saved = (await call(CHANNELS.templatesSave, { title: 'Ревью', body: 'Проверь' })) as PromptTemplate
    expect(saved.title).toBe('Ревью')
    expect(sent).toHaveLength(1)
    expect(sent[0]![0]).toBe('templates:changed')
    expect((sent[0]![1] as PromptTemplate[]).map((t) => t.id)).toEqual([saved.id])

    expect(await call(CHANNELS.templatesDelete, saved.id)).toBe(true)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(['templates:changed', []])
  })
})

describe('templates IPC: стартовые промты', () => {
  test('стартовый шаблон сохраняется с проектами и местом', async () => {
    const saved = (await call(CHANNELS.templatesSave, {
      title: 'Изучи',
      body: 'Изучи {{project}}',
      starter: true,
      projects: ['c:\\work\\app', 'srv1:/home/u/p']
    })) as PromptTemplate
    expect(saved).toMatchObject({ starter: true, projects: ['c:\\work\\app', 'srv1:/home/u/p'], order: 0 })
    expect((sent[0]![1] as PromptTemplate[])[0]).toEqual(saved)
  })

  test('неверные стартовые поля — черновик не принят', async () => {
    const base = { title: 'т', body: 'текст' }
    expect(await call(CHANNELS.templatesSave, { ...base, starter: 'yes' })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: 1 })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, projects: 'c:\\a' })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, projects: ['c:\\a', 42] })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, projects: [''] })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, projects: ['x'.repeat(1101)] })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, order: 'первый' })).toBeNull()
    expect(await call(CHANNELS.templatesSave, { ...base, starter: true, order: Number.NaN })).toBeNull()
    expect(sent).toEqual([])
  })

  test('проекты: повторы убраны, сверх предела отрезано; чужие поля не сохраняются', async () => {
    const projects = ['p0', 'p0', ...Array.from({ length: 80 }, (_v, i) => `p${i}`)]
    const saved = (await call(CHANNELS.templatesSave, { title: 'т', body: 'текст', starter: true, projects, чужое: 1 })) as PromptTemplate
    expect(saved.projects).toHaveLength(50)
    expect(saved.projects!.slice(0, 2)).toEqual(['p0', 'p1'])
    expect(Object.keys(saved).sort()).toEqual(['body', 'createdAt', 'id', 'order', 'origin', 'projects', 'starter', 'title', 'updatedAt'])
  })

  test('templatesSaveMany меняет порядок стартовых по id', async () => {
    const a = (await call(CHANNELS.templatesSave, { title: 'А', body: 'раз', starter: true })) as PromptTemplate
    const b = (await call(CHANNELS.templatesSave, { title: 'Б', body: 'два', starter: true })) as PromptTemplate
    expect(
      await call(CHANNELS.templatesSaveMany, [
        { id: a.id, title: a.title, body: a.body, order: 1 },
        { id: b.id, title: b.title, body: b.body, order: 0 }
      ])
    ).toBe(2)
    const list = (await call(CHANNELS.templatesList)) as PromptTemplate[]
    expect(list).toHaveLength(2)
    expect(list.find((t) => t.id === a.id)!.order).toBe(1)
    expect(list.find((t) => t.id === b.id)!.order).toBe(0)
  })
})

describe('harvest IPC', () => {
  test('исключения — массив строк не длиннее 200, иначе []', async () => {
    handlers.clear()
    const asked: string[][] = []
    const harvest = {
      preview: async (ex: string[]) => (asked.push(ex), { projects: [] }),
      run: async (ex: string[]) => (asked.push(ex), { kind: 'empty' }),
      cancel: vi.fn()
    }
    registerTemplatesIpc({ library: new TemplateLibrary(dir), getWindow: () => null, harvest: harvest as never })
    await call(CHANNELS.harvestPreview, ['a', 'b'])
    await call(CHANNELS.harvestPreview, 'a')
    await call(CHANNELS.harvestRun, Array.from({ length: 201 }, (_v, i) => String(i)))
    await call(CHANNELS.harvestRun, ['ok', 42])
    await call(CHANNELS.harvestCancel)
    expect(asked).toEqual([['a', 'b'], [], [], []])
    expect(harvest.cancel).toHaveBeenCalledOnce()
  })
})

describe('sanitizeTemplateDraft', () => {
  test('поля проверяются и обрезаются по правилам', () => {
    expect(sanitizeTemplateDraft(null)).toBeNull()
    expect(sanitizeTemplateDraft({ body: 'x'.repeat(20_001) })).toBeNull()
    expect(sanitizeTemplateDraft({ title: 'x'.repeat(81), body: 'т' })).toBeNull()
    expect(sanitizeTemplateDraft({ id: '../x', body: 'т' })).toBeNull()
    expect(sanitizeTemplateDraft({ body: 'т', origin: 'чужой' })).toEqual({ title: 'т', body: 'т', origin: 'manual' })
    expect(sanitizeTemplateDraft({ id: 'a_B-1', title: '  Ревью ', body: '  текст \n', origin: 'harvest' })).toEqual({
      id: 'a_B-1',
      title: 'Ревью',
      body: 'текст',
      origin: 'harvest'
    })
    expect(sanitizeTemplateDraft({ body: '\n\nпервая\nвторая' })!.title).toBe('первая')
    // 1.1.0: the starter fields pass as they are when they are right.
    expect(sanitizeTemplateDraft({ body: 'т', starter: false, projects: [], order: -2.5 })).toEqual({
      title: 'т',
      body: 'т',
      origin: 'manual',
      starter: false,
      projects: [],
      order: -2.5
    })
  })
})
