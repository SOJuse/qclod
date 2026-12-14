// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { TemplateManagerView, type StarterProject } from '@renderer/components/templates/TemplateManager'
import type { PromptTemplate, TemplateDraft } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECTS: StarterProject[] = [
  { key: 'c:\\work\\app', name: 'app', path: 'C:\\work\\app' },
  { key: 'c:\\work\\site', name: 'site', path: 'C:\\work\\site' }
]

function tpl(id: string, title: string, patch: Partial<PromptTemplate> = {}): PromptTemplate {
  return { id, title, body: `текст ${title}`, origin: 'manual', createdAt: 1, updatedAt: 1, ...patch }
}

const LIST: PromptTemplate[] = [
  tpl('plain', 'Обычный', { updatedAt: 50 }),
  tpl('s2', 'Второй', { starter: true, order: 1, projects: ['c:\\work\\site'] }),
  tpl('s1', 'Первый', { starter: true, order: 0 }),
  tpl('s3', 'Третий', { starter: true, order: 2, projects: ['c:\\work\\app', 'c:\\gone'] })
]

let host: HTMLDivElement
let root: Root
let save: ReturnType<typeof vi.fn>
let saveMany: ReturnType<typeof vi.fn>

beforeEach(() => {
  save = vi.fn(async (draft: TemplateDraft) => ({ ...tpl('new', draft.title), body: draft.body }))
  saveMany = vi.fn(async (drafts: TemplateDraft[]) => drafts.length)
  ;(window as unknown as { qclod: unknown }).qclod = { templatesSave: save, templatesSaveMany: saveMany, templatesDelete: vi.fn() }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { qclod?: unknown }).qclod
})

function show(props: Partial<Parameters<typeof TemplateManagerView>[0]> = {}): void {
  act(() => {
    root.render(
      createElement(TemplateManagerView, {
        templates: LIST,
        projects: PROJECTS,
        currentProject: 'c:\\work\\app',
        onClose: vi.fn(),
        onHarvest: vi.fn(),
        ...props
      })
    )
  })
}

const all = <T extends HTMLElement = HTMLElement>(testId: string): T[] =>
  [...host.querySelectorAll<T>(`[data-testid="${testId}"]`)]
const one = <T extends HTMLElement = HTMLElement>(testId: string): T => all<T>(testId)[0]!
const click = (el: HTMLElement): void =>
  act(() => {
    el.click()
  })
const titles = (): string[] => all('tpl-item').map((row) => row.querySelector('.template-row-title')!.textContent!)
const submit = async (): Promise<void> => {
  await act(async () => {
    one<HTMLButtonElement>('tpl-save').click()
  })
}
/** Types into a controlled field the way React hears it. */
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('менеджер шаблонов: стартовые промты', () => {
  test('фильтр «Все / Стартовые»: стартовые в порядке кнопок, с тем, где они показаны', () => {
    show()
    expect(one('tpl-filter-all').getAttribute('aria-pressed')).toBe('true')
    expect(titles()[0]).toBe('Обычный')
    expect(all('tpl-starter-tag').map((t) => t.textContent)).toEqual(['стартовый', 'стартовый', 'стартовый'])
    expect(all('tpl-up')).toHaveLength(0)

    click(one('tpl-filter-starters'))
    expect(one('tpl-filter-starters').getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(['Первый', 'Второй', 'Третий'])
    expect(all('tpl-starter-tag').map((t) => t.textContent)).toEqual(['все проекты', 'site', 'проектов: 2'])
    expect(one('tpl-new').textContent).toBe('Новый стартовый промт')
  })

  test('initialFilter: менеджер открывается сразу на стартовых; без них — подсказка', () => {
    show({ initialFilter: 'starters' })
    expect(titles()).toEqual(['Первый', 'Второй', 'Третий'])
    act(() => root.unmount())
    root = createRoot(host)
    show({ initialFilter: 'starters', templates: [tpl('plain', 'Обычный')] })
    expect(one('tpl-starters-empty').textContent).toContain('Стартовых промтов пока нет.')
  })

  test('вверх и вниз меняют порядок кнопок; края не двигаются', () => {
    show({ initialFilter: 'starters' })
    const ups = all<HTMLButtonElement>('tpl-up')
    const downs = all<HTMLButtonElement>('tpl-down')
    expect(ups[0]!.disabled).toBe(true)
    expect(downs[2]!.disabled).toBe(true)
    expect(ups[2]!.getAttribute('aria-label')).toBe('Выше: «Третий»')

    click(ups[2]!)
    expect(saveMany).toHaveBeenCalledOnce()
    expect(saveMany).toHaveBeenCalledWith([
      { id: 's3', title: 'Третий', body: 'текст Третий', origin: 'manual', order: 1 },
      { id: 's2', title: 'Второй', body: 'текст Второй', origin: 'manual', order: 2 }
    ])
    click(downs[0]!)
    expect((saveMany.mock.calls[1]![0] as TemplateDraft[]).map((d) => [d.id, d.order])).toEqual([
      ['s2', 0],
      ['s1', 1]
    ])
  })

  test('в поиске порядок не двигают', () => {
    show({ initialFilter: 'starters' })
    type(one<HTMLInputElement>('tpl-search'), 'втор')
    expect(titles()).toEqual(['Второй'])
    expect(all('tpl-up')).toHaveLength(0)
  })

  test('переключатель «Стартовый промт» и выбор проектов: текущий отмечен заранее', async () => {
    show()
    click(one('tpl-new'))
    expect(one('tpl-vars-hint').textContent).toContain('{{project}}, {{path}}, {{branch}}, {{date}}, {{os}}')
    const starter = one<HTMLInputElement>('tpl-starter')
    expect(starter.checked).toBe(false)
    expect(starter.closest('label')!.textContent).toBe('Стартовый промт — кнопка в начале чата')
    expect(all('tpl-scope')).toHaveLength(0)

    click(starter)
    expect(one<HTMLInputElement>('tpl-scope-all').checked).toBe(true)
    expect(one('tpl-scope').textContent).toContain('Во всех проектах')
    expect(one('tpl-scope').textContent).toContain('Только в выбранных')
    expect(all('tpl-projects')).toHaveLength(0)

    click(one('tpl-scope-chosen'))
    const boxes = all<HTMLInputElement>('tpl-project')
    expect(boxes.map((b) => [b.closest('label')!.textContent, b.closest('label')!.title, b.checked])).toEqual([
      ['app', 'C:\\work\\app', true],
      ['site', 'C:\\work\\site', false]
    ])
    click(boxes[1]!)
    type(one<HTMLInputElement>('tpl-title'), 'Мой старт')
    type(one<HTMLTextAreaElement>('tpl-body'), 'Изучи {{project}}')
    await submit()
    expect(save).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith({
      title: 'Мой старт',
      body: 'Изучи {{project}}',
      starter: true,
      projects: ['c:\\work\\app', 'c:\\work\\site']
    })
  })

  test('«Только в выбранных» без единого проекта не сохраняется', () => {
    show()
    click(one('tpl-new'))
    type(one<HTMLTextAreaElement>('tpl-body'), 'текст')
    click(one('tpl-starter'))
    click(one('tpl-scope-chosen'))
    click(one('tpl-project'))
    expect(one('tpl-scope-empty').textContent).toBe('Отметьте хотя бы один проект.')
    expect(one<HTMLButtonElement>('tpl-save').disabled).toBe(true)
    click(one('tpl-scope-all'))
    expect(one<HTMLButtonElement>('tpl-save').disabled).toBe(false)
  })

  test('стартовый открывается со своими проектами, пропавший проект можно снять; выключение снимает кнопку', async () => {
    show({ initialFilter: 'starters' })
    click(all('tpl-item')[2]!)
    expect(one<HTMLInputElement>('tpl-starter').checked).toBe(true)
    expect(one<HTMLInputElement>('tpl-scope-chosen').checked).toBe(true)
    expect(all<HTMLInputElement>('tpl-project').map((b) => [b.dataset['project'], b.checked])).toEqual([
      ['c:\\work\\app', true],
      ['c:\\work\\site', false],
      ['c:\\gone', true]
    ])
    click(one('tpl-starter'))
    await submit()
    expect(save).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith({ id: 's3', title: 'Третий', body: 'текст Третий', starter: false, projects: [] })
  })

  test('newStarter: редактор открыт на новом стартовом для проекта этого чата', async () => {
    show({ newStarter: true, initialFilter: 'starters' })
    expect(one<HTMLInputElement>('tpl-starter').checked).toBe(true)
    expect(one<HTMLInputElement>('tpl-scope-chosen').checked).toBe(true)
    expect(all<HTMLInputElement>('tpl-project').map((b) => b.checked)).toEqual([true, false])
    expect(document.activeElement).toBe(one('tpl-title'))
    type(one<HTMLTextAreaElement>('tpl-body'), 'Начнём')
    click(one('tpl-scope-all'))
    await submit()
    expect(save).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith({ title: '', body: 'Начнём', starter: true, projects: [] })
  })
})
