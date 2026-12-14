import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TEMPLATES_FILE, TemplateLibrary, loadTemplates } from '@main/store/templatesStore'
import { TEMPLATE_LIMITS } from '@shared/types'

let dir: string
let clock = 1000
let seq = 0
const deps = { now: () => clock, newId: () => `id${++seq}` }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qclod-templates-'))
  clock = 1000
  seq = 0
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function file(): string {
  return join(dir, TEMPLATES_FILE)
}

describe('TemplateLibrary', () => {
  test('save и list переживают перезагрузку из файла', () => {
    const lib = new TemplateLibrary(dir, deps)
    lib.save({ title: 'Ревью', body: 'Проверь {{ветку}}' })
    clock = 2000
    lib.save({ title: 'Тесты', body: 'Напиши тесты', origin: 'harvest' })

    const again = new TemplateLibrary(dir, deps)
    expect(again.list().map((t) => t.title)).toEqual(['Тесты', 'Ревью'])
    expect(again.list()[0]).toMatchObject({ origin: 'harvest', createdAt: 2000, updatedAt: 2000 })
    expect(loadTemplates(dir)).toHaveLength(2)
    const stored = JSON.parse(readFileSync(file(), 'utf8'))
    expect(stored.version).toBe(1)
    expect(existsSync(`${file()}.tmp`)).toBe(false)
  })

  test('пустое название берётся из первой строки текста', () => {
    const lib = new TemplateLibrary(dir, deps)
    const body = `\n  ${'длинная первая строка '.repeat(5)}\nвторая`
    const saved = lib.save({ title: '  ', body })
    expect(saved).not.toBeNull()
    expect(saved!.title.length).toBeLessThanOrEqual(60)
    expect(saved!.title.startsWith('длинная первая строка')).toBe(true)
    expect(saved!.title.endsWith('…')).toBe(true)
  })

  test('save с id обновляет, createdAt прежний', () => {
    const lib = new TemplateLibrary(dir, deps)
    const first = lib.save({ title: 'А', body: 'раз' })!
    clock = 5000
    const updated = lib.save({ id: first.id, title: 'Б', body: 'два' })!
    expect(updated).toMatchObject({ id: first.id, title: 'Б', body: 'два', createdAt: 1000, updatedAt: 5000 })
    expect(lib.list()).toHaveLength(1)

    const stranger = lib.save({ id: 'nobody', title: 'В', body: 'три' })!
    expect(stranger.id).not.toBe('nobody')
    expect(lib.list()).toHaveLength(2)
  })

  test('501-й шаблон не сохраняется, save даёт null', () => {
    const lib = new TemplateLibrary(dir, deps)
    for (let i = 0; i < TEMPLATE_LIMITS.maxCount; i++) {
      expect(lib.saveMany([{ title: `t${i}`, body: `b${i}` }])).toBe(1)
    }
    expect(lib.list()).toHaveLength(500)
    expect(lib.save({ title: 'лишний', body: 'x' })).toBeNull()
    expect(lib.saveMany([{ title: 'лишний', body: 'x' }])).toBe(0)
    // Editing an existing one still works at the limit.
    const some = lib.list()[0]!
    expect(lib.save({ id: some.id, title: 'правка', body: 'y' })).not.toBeNull()
  })

  test('битый файл переименовывается в .bad, а не затирается', () => {
    writeFileSync(file(), '{oops', 'utf8')
    expect(loadTemplates(dir)).toEqual([])
    expect(readFileSync(`${file()}.bad`, 'utf8')).toBe('{oops')

    writeFileSync(file(), '{oops', 'utf8')
    const lib = new TemplateLibrary(dir, deps)
    expect(lib.list()).toEqual([])
    lib.save({ title: 'новый', body: 'текст' })
    const stored = JSON.parse(readFileSync(file(), 'utf8'))
    expect(stored.templates).toHaveLength(1)
    expect(readFileSync(`${file()}.bad`, 'utf8')).toBe('{oops')
  })

  test('файл не той формы тоже уходит в .bad', () => {
    writeFileSync(file(), JSON.stringify({ version: 1, templates: 'нет' }), 'utf8')
    expect(loadTemplates(dir)).toEqual([])
    expect(existsSync(`${file()}.bad`)).toBe(true)
  })

  test('запись с неверным полем пропускается, остальные читаются', () => {
    const good = { id: 'a', title: 'Хороший', body: 'текст', origin: 'manual', createdAt: 1, updatedAt: 2 }
    writeFileSync(
      file(),
      JSON.stringify({
        version: 1,
        templates: [
          good,
          { ...good, id: 'b', body: 42 },
          { ...good, id: 'c', origin: 'чужой' },
          { ...good, id: 'bad id with spaces' },
          null
        ]
      }),
      'utf8'
    )
    expect(loadTemplates(dir).map((t) => t.id)).toEqual(['a'])
    expect(existsSync(`${file()}.bad`)).toBe(false)
  })

  test('файл до 1.1.0 читается как был: без стартовых полей', () => {
    const old = { id: 'a', title: 'Старый', body: 'текст', origin: 'harvest', createdAt: 1, updatedAt: 2 }
    writeFileSync(file(), JSON.stringify({ version: 1, templates: [old] }), 'utf8')
    expect(loadTemplates(dir)).toEqual([old])
    const lib = new TemplateLibrary(dir, deps)
    lib.save({ title: 'Новый', body: 'ещё' })
    const stored = JSON.parse(readFileSync(file(), 'utf8'))
    expect(stored.templates[0]).toEqual(old)
    expect(existsSync(`${file()}.bad`)).toBe(false)
  })

  test('стартовые поля из файла: лишнее отброшено, проектов не больше предела, шаблон остаётся', () => {
    const base = { title: 'Т', body: 'текст', origin: 'manual', createdAt: 1, updatedAt: 2 }
    const many = Array.from({ length: TEMPLATE_LIMITS.projects + 20 }, (_v, i) => `c:\\p${i}`)
    writeFileSync(
      file(),
      JSON.stringify({
        version: 1,
        templates: [
          { ...base, id: 'a', starter: true, projects: ['c:\\a', 'c:\\a', 42, '', 'x'.repeat(2000)], order: 3, чужое: 1 },
          { ...base, id: 'b', starter: 'да', projects: ['c:\\b'], order: 1 },
          { ...base, id: 'c', starter: true, projects: 'c:\\c', order: 'первый' },
          { ...base, id: 'd', starter: true, projects: many },
          { ...base, id: 'e', projects: ['c:\\e'], order: 5 }
        ]
      }),
      'utf8'
    )
    const byId = new Map(loadTemplates(dir).map((t) => [t.id, t]))
    expect(byId.get('a')).toEqual({ ...base, id: 'a', starter: true, projects: ['c:\\a'], order: 3 })
    // Not `true` — not a starter, and its projects and place mean nothing.
    expect(byId.get('b')).toEqual({ ...base, id: 'b' })
    expect(byId.get('c')).toEqual({ ...base, id: 'c', starter: true })
    expect(byId.get('d')!.projects).toHaveLength(TEMPLATE_LIMITS.projects)
    expect(byId.get('e')).toEqual({ ...base, id: 'e' })
  })

  test('стартовый: новый встаёт последним, порядок и проекты переживают перезагрузку', () => {
    const lib = new TemplateLibrary(dir, deps)
    const a = lib.save({ title: 'А', body: 'раз', starter: true })!
    const b = lib.save({ title: 'Б', body: 'два', starter: true, projects: ['c:\\work\\app'] })!
    const plain = lib.save({ title: 'В', body: 'три' })!
    expect(a).toMatchObject({ starter: true, order: 0 })
    expect(a.projects).toBeUndefined()
    expect(b).toMatchObject({ starter: true, order: 1, projects: ['c:\\work\\app'] })
    expect(plain.starter).toBeUndefined()
    expect(plain.order).toBeUndefined()

    const again = new TemplateLibrary(dir, deps).list()
    expect(again.find((t) => t.id === b.id)).toEqual(b)
  })

  test('правка без стартовых полей их не трогает; starter: false снимает кнопку целиком', () => {
    const lib = new TemplateLibrary(dir, deps)
    const a = lib.save({ title: 'А', body: 'раз', starter: true, projects: ['p1'] })!
    clock = 2000
    const renamed = lib.save({ id: a.id, title: 'А2', body: 'раз' })!
    expect(renamed).toMatchObject({ starter: true, projects: ['p1'], order: 0, updatedAt: 2000 })

    // «Во всех проектах»: an empty list.
    const everywhere = lib.save({ id: a.id, title: 'А2', body: 'раз', projects: [] })!
    expect(everywhere.starter).toBe(true)
    expect(everywhere.projects).toBeUndefined()

    const off = lib.save({ id: a.id, title: 'А2', body: 'раз', starter: false })!
    expect(off).toEqual({ id: a.id, title: 'А2', body: 'раз', origin: 'manual', createdAt: 1000, updatedAt: 2000 })
  })

  test('смена места — не правка: updatedAt прежний', () => {
    const lib = new TemplateLibrary(dir, deps)
    const a = lib.save({ title: 'А', body: 'раз', starter: true })!
    clock = 9000
    const moved = lib.save({ id: a.id, title: 'А', body: 'раз', order: 7 })!
    expect(moved).toMatchObject({ order: 7, updatedAt: 1000 })
  })

  test('remove и onChange', () => {
    const lib = new TemplateLibrary(dir, deps)
    const seen: number[] = []
    const off = lib.onChange((list) => seen.push(list.length))
    const t = lib.save({ title: 'А', body: 'раз' })!
    expect(lib.remove('nobody')).toBe(false)
    expect(lib.remove(t.id)).toBe(true)
    off()
    lib.save({ title: 'Б', body: 'два' })
    expect(seen).toEqual([1, 0])
    expect(new TemplateLibrary(dir, deps).list()).toHaveLength(1)
  })
})
