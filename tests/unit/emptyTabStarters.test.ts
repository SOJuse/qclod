// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { EmptyTab, type StarterActions } from '@renderer/components/EmptyTab'
import { EXAMPLE_STARTERS } from '@renderer/input/starters'
import type { TemplateVars } from '@renderer/input/templates'
import type { PromptTemplate, TemplateDraft } from '@shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VARS: TemplateVars = { project: 'qclod', path: 'C:\\work\\qclod', branch: 'main', date: '2026-12-15', os: 'Windows' }

function starter(id: string, title: string, body: string): PromptTemplate {
  return { id, title, body, origin: 'manual', createdAt: 1, updatedAt: 1, starter: true }
}

const READY = starter('a', 'Изучи проект', 'Изучи {{project}} в {{ Path }}\nветка {{BRANCH}}')
const NEEDS_HAND = starter('b', 'Задача', 'В {{project}} сделай {{что именно}}')

let host: HTMLDivElement
let root: Root
let actions: { [K in keyof StarterActions]: ReturnType<typeof vi.fn> }
let saveMany: ReturnType<typeof vi.fn>

beforeEach(() => {
  saveMany = vi.fn(async (drafts: TemplateDraft[]) => drafts.length)
  ;(window as unknown as { qclod: unknown }).qclod = {
    platform: 'win32',
    listHistory: async () => [],
    templatesSaveMany: saveMany
  }
  actions = { send: vi.fn(), insert: vi.fn(), manage: vi.fn() }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { qclod?: unknown }).qclod
})

async function show(starters: PromptTemplate[] | null, extra: { hotkeys?: boolean } = {}): Promise<void> {
  await act(async () => {
    root.render(
      createElement(EmptyTab, {
        tabId: 't',
        cwd: 'C:\\work\\qclod',
        onOpenSession: vi.fn(),
        ...(starters === null ? {} : { starters, vars: VARS, starterActions: actions as unknown as StarterActions }),
        ...extra
      })
    )
  })
}

const all = <T extends HTMLElement = HTMLElement>(testId: string): T[] =>
  [...host.querySelectorAll<T>(`[data-testid="${testId}"]`)]
const one = <T extends HTMLElement = HTMLElement>(testId: string): T => all<T>(testId)[0]!
const click = (el: HTMLElement, init: MouseEventInit = {}): void =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }))
  })
const key = (init: KeyboardEventInit): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    window.dispatchEvent(event)
  })
  return event
}

describe('пустой чат: «Начать с промта»', () => {
  test('по кнопке на стартовый: название, первая строка и весь текст с подставленными переменными', async () => {
    await show([READY, NEEDS_HAND])
    expect(host.querySelector('.starters-title')!.textContent).toBe('Начать с промта')
    const buttons = all('starter-send')
    expect(buttons.map((b) => b.querySelector('.starter-title')!.textContent)).toEqual(['Изучи проект', 'Задача'])
    expect(buttons[0]!.querySelector('.starter-line')!.textContent).toBe('Изучи qclod в C:\\work\\qclod')
    const preview = all('starter-preview')[0]!
    expect(preview.getAttribute('role')).toBe('tooltip')
    expect(buttons[0]!.getAttribute('aria-describedby')).toBe(preview.id)
    expect(preview.querySelector('pre')!.textContent).toBe('Изучи qclod в C:\\work\\qclod\nветка main')
    // The block stands before the recent conversations' place and the tips.
    const block = one('starters')
    expect(block.compareDocumentPosition(one('empty-tips')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('клик отправляет заполненный текст первым сообщением', async () => {
    await show([READY])
    click(one('starter-send'))
    expect(actions.send).toHaveBeenCalledOnce()
    expect(actions.send).toHaveBeenCalledWith('Изучи qclod в C:\\work\\qclod\nветка main')
    expect(actions.insert).not.toHaveBeenCalled()
  })

  test('осталось {{…}} — не отправляется, а вставляется в поле', async () => {
    await show([READY, NEEDS_HAND])
    const button = all('starter-send')[1]!
    expect(button.dataset['needsFilling']).toBe('true')
    expect(all('starter-preview')[1]!.textContent).toContain('промт попадёт в поле ввода')
    click(button)
    expect(actions.send).not.toHaveBeenCalled()
    expect(actions.insert).toHaveBeenCalledOnce()
    expect(actions.insert).toHaveBeenCalledWith('В qclod сделай {{что именно}}')
  })

  test('Shift+клик и кнопка «В поле» вставляют без отправки', async () => {
    await show([READY])
    click(one('starter-send'), { shiftKey: true })
    click(one('starter-insert'))
    expect(one('starter-insert').getAttribute('aria-label')).toBe('В поле: «Изучи проект»')
    expect(actions.send).not.toHaveBeenCalled()
    expect(actions.insert.mock.calls).toEqual([
      ['Изучи qclod в C:\\work\\qclod\nветка main'],
      ['Изучи qclod в C:\\work\\qclod\nветка main']
    ])
  })

  test('«Новый стартовый промт» и «Настроить» открывают менеджер', async () => {
    await show([READY])
    expect(one('starter-new').textContent).toBe('Новый стартовый промт')
    click(one('starter-new'))
    click(one('starter-manage'))
    expect(actions.manage.mock.calls).toEqual([['new'], ['list']])
    expect(all('starter-more')).toHaveLength(0)
  })

  test('кнопок не больше шести, остальное за «Ещё…»', async () => {
    const many = Array.from({ length: 8 }, (_v, i) => starter(`s${i}`, `Промт ${i}`, `текст ${i}`))
    await show(many)
    expect(all('starter-send')).toHaveLength(6)
    expect(one('starter-more').textContent).toBe('Ещё…')
    click(one('starter-more'))
    expect(actions.manage).toHaveBeenCalledOnce()
    expect(actions.manage).toHaveBeenCalledWith('list')
  })

  test('Alt+цифра отправляет стартовый — только когда клавиши у этого чата', async () => {
    await show([READY, NEEDS_HAND], { hotkeys: true })
    expect(all('starter-send')[0]!.querySelector('kbd')!.textContent).toBe('Alt+1')
    const sent = key({ code: 'Digit1', key: '1', altKey: true })
    expect(sent.defaultPrevented).toBe(true)
    expect(actions.send).toHaveBeenCalledOnce()
    expect(actions.send).toHaveBeenCalledWith('Изучи qclod в C:\\work\\qclod\nветка main')
    key({ code: 'Digit2', key: '2', altKey: true })
    expect(actions.insert).toHaveBeenCalledOnce()
    expect(actions.insert).toHaveBeenCalledWith('В qclod сделай {{что именно}}')

    // No third starter; AltGr and plain digits are typing; a sheet owns the keys.
    expect(key({ code: 'Digit3', key: '3', altKey: true }).defaultPrevented).toBe(false)
    key({ code: 'Digit1', key: '1', altKey: true, ctrlKey: true })
    key({ code: 'Digit1', key: '1' })
    const sheet = document.createElement('div')
    sheet.setAttribute('aria-modal', 'true')
    document.body.appendChild(sheet)
    key({ code: 'Digit1', key: '1', altKey: true })
    sheet.remove()
    expect(actions.send).toHaveBeenCalledOnce()

    await show([READY, NEEDS_HAND], { hotkeys: false })
    expect(all('starter-send')[0]!.querySelector('kbd')).toBeNull()
    key({ code: 'Digit1', key: '1', altKey: true })
    expect(actions.send).toHaveBeenCalledOnce()
  })

  test('стартовых нет: одна строка, «Создать» и «Добавить примеры» — три шаблона', async () => {
    await show([])
    const block = one('starters')
    expect(block.textContent).toContain('Стартовые промты: свои заготовки для начала чата — одной кнопкой.')
    expect(all('starter-send')).toHaveLength(0)
    expect(one('starter-new').textContent).toBe('Создать')
    click(one('starter-new'))
    expect(actions.manage).toHaveBeenCalledOnce()
    expect(actions.manage).toHaveBeenCalledWith('new')

    expect(one('starter-examples').textContent).toBe('Добавить примеры')
    await act(async () => {
      one('starter-examples').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(saveMany).toHaveBeenCalledOnce()
    expect(saveMany).toHaveBeenCalledWith(EXAMPLE_STARTERS)
    const drafts = saveMany.mock.calls[0]![0] as TemplateDraft[]
    expect(drafts.map((d) => d.title)).toEqual(['Изучи проект', 'Продолжим работу', 'Ревью изменений'])
    expect(drafts.every((d) => d.starter === true && d.origin === 'manual' && d.projects === undefined)).toBe(true)
    expect(all('starter-examples-failed')).toHaveLength(0)
  })

  test('примеры не сохранились — об этом сказано', async () => {
    saveMany.mockResolvedValueOnce(0)
    await show([])
    await act(async () => {
      one('starter-examples').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(one('starter-examples-failed').textContent).toBe('Примеры не сохранились.')
  })

  test('без действий блока нет: экран как был', async () => {
    await show(null)
    expect(all('starters')).toHaveLength(0)
    expect(all('empty-tips')).toHaveLength(1)
  })
})
