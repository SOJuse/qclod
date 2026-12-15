import { describe, expect, test, vi } from 'vitest'
import { sanitizeTemplateDraft } from '@main/tabs/sanitize'
import { EXAMPLE_STARTERS, moveStarter, orderedStarters, starterShownIn, startersFor } from '@renderer/input/starters'
import {
  fillTemplateVars,
  hasPlaceholder,
  insertTemplate,
  templateHits,
  templateItems,
  templateVars,
  type TemplateVars
} from '@renderer/input/templates'
import { slashItems } from '@renderer/input/slash'
import { templatesProvider } from '@renderer/palette/templates'
import { commandsProvider } from '@renderer/palette/commands'
import { APP_ACTIONS } from '@renderer/app/shortcuts'
import type { PaletteContext } from '@renderer/palette/types'
import { projectKey } from '@shared/projects'
import type { PromptTemplate } from '@shared/types'

const VARS: TemplateVars = { project: 'qclod', path: 'C:\\work\\qclod', branch: 'feat/1.1.0', date: '2026-12-15', os: 'Windows' }

function tpl(id: string, patch: Partial<PromptTemplate> = {}): PromptTemplate {
  return { id, title: `Шаблон ${id}`, body: `текст ${id}`, origin: 'manual', createdAt: 1, updatedAt: 1, ...patch }
}

describe('fillTemplateVars: что Qclod подставляет сам', () => {
  test('все пять переменных', () => {
    expect(fillTemplateVars('{{project}} | {{path}} | {{branch}} | {{date}} | {{os}}', VARS)).toBe(
      'qclod | C:\\work\\qclod | feat/1.1.0 | 2026-12-15 | Windows'
    )
  })

  test('регистр и пробелы внутри скобок не важны, повторы подставляются все', () => {
    expect(fillTemplateVars('{{ Project }} {{PATH}} {{  branch}} {{Date  }} {{oS}} {{project}}', VARS)).toBe(
      'qclod C:\\work\\qclod feat/1.1.0 2026-12-15 Windows qclod'
    )
  })

  test('чужие {{…}} остаются местами для заполнения', () => {
    const text = fillTemplateVars('Проверь {{ветку}} в {{project}}: {{что именно}} {{projects}} {{}}', VARS)
    expect(text).toBe('Проверь {{ветку}} в qclod: {{что именно}} {{projects}} {{}}')
    expect(hasPlaceholder(text)).toBe(true)
    expect(hasPlaceholder(fillTemplateVars('В {{project}} на {{branch}}', VARS))).toBe(false)
  })

  test('ветки нет — пустая строка; знаки $ в пути не ломают подстановку', () => {
    expect(fillTemplateVars('[{{branch}}]', { ...VARS, branch: '' })).toBe('[]')
    expect(fillTemplateVars('{{path}}', { ...VARS, path: 'C:\\$&\\$1' })).toBe('C:\\$&\\$1')
  })

  test('после подстановки выделяется первое оставшееся место', () => {
    const body = fillTemplateVars('В {{project}}: {{задача}}', VARS)
    const result = insertTemplate('', 0, 0, body)
    expect(result.text.slice(result.selStart, result.selEnd)).toBe('{{задача}}')
  })
})

describe('templateVars: переменные одного чата', () => {
  test('имя папки, путь, ветка, локальная дата и система', () => {
    const now = new Date(2026, 0, 5, 23, 59)
    expect(templateVars({ cwd: 'C:\\work\\qclod\\', branch: 'main', platform: 'win32', now })).toEqual({
      project: 'qclod',
      path: 'C:\\work\\qclod\\',
      branch: 'main',
      date: '2026-01-05',
      os: 'Windows'
    })
    expect(templateVars({ cwd: '/home/u/app', branch: null, platform: 'darwin', now })).toMatchObject({
      project: 'app',
      branch: '',
      os: 'macOS'
    })
    expect(templateVars({ cwd: '/srv/p', platform: 'linux', now }).os).toBe('Linux')
  })
})

describe('стартовые промты: где и в каком порядке', () => {
  const here = projectKey('C:\\Work\\App')
  const list = [
    tpl('plain'),
    tpl('late', { starter: true, order: 5 }),
    tpl('first', { starter: true, order: 0 }),
    tpl('elsewhere', { starter: true, order: 1, projects: [projectKey('C:\\other')] }),
    tpl('here', { starter: true, order: 2, projects: [here, 'srv1:/home/u/p'] }),
    tpl('no-order-new', { starter: true, createdAt: 9 }),
    tpl('no-order-old', { starter: true, createdAt: 3 })
  ]

  test('без проектов — везде; с проектами — только в них; ключ проекта тот же, что в боковой панели', () => {
    expect(startersFor(list, projectKey('c:/work/app/')).map((t) => t.id)).toEqual([
      'first',
      'here',
      'late',
      'no-order-old',
      'no-order-new'
    ])
    expect(startersFor(list, projectKey('C:\\other')).map((t) => t.id)).toEqual([
      'first',
      'elsewhere',
      'late',
      'no-order-old',
      'no-order-new'
    ])
    // The same folder on a server is another project.
    expect(startersFor(list, projectKey('/home/u/p', 'srv1')).map((t) => t.id)).toContain('here')
    expect(startersFor(list, projectKey('/home/u/p')).map((t) => t.id)).not.toContain('here')
    expect(starterShownIn(tpl('plain'), here)).toBe(false)
    expect(starterShownIn(tpl('x', { starter: true, projects: [] }), here)).toBe(true)
  })

  test('порядок: по order, без него — в конце, старые раньше', () => {
    expect(orderedStarters(list).map((t) => t.id)).toEqual([
      'first',
      'elsewhere',
      'here',
      'late',
      'no-order-old',
      'no-order-new'
    ])
  })

  test('moveStarter: сосед меняется местами, номера идут подряд, края не двигаются', () => {
    const three = [tpl('a', { starter: true, order: 0 }), tpl('b', { starter: true, order: 1 }), tpl('c', { starter: true, order: 2 })]
    expect(moveStarter(three, 'c', -1)).toEqual([
      { id: 'c', title: 'Шаблон c', body: 'текст c', origin: 'manual', order: 1 },
      { id: 'b', title: 'Шаблон b', body: 'текст b', origin: 'manual', order: 2 }
    ])
    expect(moveStarter(three, 'a', -1)).toEqual([])
    expect(moveStarter(three, 'c', 1)).toEqual([])
    expect(moveStarter(three, 'nobody', 1)).toEqual([])
    // Starters without a number get one, so the next move has something to swap.
    const loose = [tpl('x', { starter: true, createdAt: 1 }), tpl('y', { starter: true, createdAt: 2 })]
    expect(moveStarter(loose, 'y', -1).map((d) => [d.id, d.order])).toEqual([
      ['y', 0],
      ['x', 1]
    ])
  })

  test('примеры — три стартовых шаблона, которые main примет', () => {
    expect(EXAMPLE_STARTERS.map((d) => d.title)).toEqual(['Изучи проект', 'Продолжим работу', 'Ревью изменений'])
    for (const draft of EXAMPLE_STARTERS) {
      expect(sanitizeTemplateDraft(draft)).toMatchObject({ title: draft.title, origin: 'manual', starter: true })
      // Nothing is left to fill by hand: one click sends it.
      expect(hasPlaceholder(fillTemplateVars(draft.body, VARS))).toBe(false)
    }
  })
})

describe('стартовые первыми в списке / и в Ctrl+K пустого чата', () => {
  const old = tpl('starter-old', { title: 'Изучи проект', starter: true, order: 0, updatedAt: 1 })
  const second = tpl('starter-2', { title: 'Продолжим', starter: true, order: 1, updatedAt: 2 })
  const fresh = tpl('fresh', { title: 'Свежий', updatedAt: 100 })
  const all = [fresh, second, old]

  test('без запроса: стартовые в своём порядке, потом новые; без них — как раньше', () => {
    expect(templateItems(all, '').map((i) => i.id)).toEqual(['tpl:fresh', 'tpl:starter-2', 'tpl:starter-old'])
    expect(templateItems(all, '', [old, second]).map((i) => i.id)).toEqual(['tpl:starter-old', 'tpl:starter-2', 'tpl:fresh'])
    expect(slashItems([], all, '', [], [old, second]).map((i) => i.id)).toEqual(['tpl:starter-old', 'tpl:starter-2', 'tpl:fresh'])
    expect(slashItems([], all, '', []).map((i) => i.id)).toEqual(['tpl:fresh', 'tpl:starter-2', 'tpl:starter-old'])
  })

  test('с запросом лучшее совпадение всё равно выше, стартовый — первый среди равных', () => {
    const twins = [tpl('n', { title: 'Ревью', updatedAt: 50 }), tpl('s', { title: 'Ревью', starter: true, updatedAt: 1 })]
    expect(templateHits(twins, 'ревью').map((h) => h.id)).toEqual(['n', 's'])
    expect(templateHits(twins, 'ревью', undefined, [twins[1]!]).map((h) => h.id)).toEqual(['s', 'n'])
    expect(templateItems(all, 'свеж', [old, second]).map((i) => i.id)).toEqual(['tpl:fresh'])
  })

  test('Ctrl+K: раздел шаблонов начинает со стартовых этого проекта', () => {
    const insertTemplate = vi.fn()
    const ctx = (starters?: PromptTemplate[]): PaletteContext =>
      ({ templates: all, ...(starters ? { starters } : {}), run: { insertTemplate } }) as unknown as PaletteContext
    expect(templatesProvider.items('', ctx(), true).map((r) => r.title)).toEqual(['Свежий', 'Продолжим', 'Изучи проект'])
    const rows = templatesProvider.items('', ctx([old, second]), true)
    expect(rows.map((r) => r.title)).toEqual(['Изучи проект', 'Продолжим', 'Свежий'])
    rows[0]!.run()
    expect(insertTemplate).toHaveBeenCalledWith('текст starter-old')
  })

  test('действие «Стартовые промты…» есть в Ctrl+K', () => {
    expect(APP_ACTIONS.find((a) => a.id === 'starterPrompts')?.label).toBe('Стартовые промты…')
    const runAction = vi.fn()
    const ctx = { sidebar: [], activeTabId: 't', files: [], commands: [], run: { runAction } } as unknown as PaletteContext
    const row = commandsProvider.items('стартовые', ctx).find((r) => r.title === 'Стартовые промты…')
    expect(row).toBeDefined()
    row!.run()
    expect(runAction).toHaveBeenCalledWith('starterPrompts')
  })
})
