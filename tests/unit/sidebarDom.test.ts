// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Sidebar, type SidebarProps } from '../../src/renderer/components/sidebar/Sidebar'
import type { SidebarProject } from '../../src/renderer/chat/sidebarModel'
import type { SessionSummary, TabState } from '../../src/shared/types'
import { MAX_TITLE } from '../../src/shared/chatTitle'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// 1.1.0: the sidebar's own manners — the title typed over in the row, the menus, the order, what is hidden by default.

const chat = (id: string, cwd: string, patch: Partial<TabState> = {}): TabState => ({
  id,
  cwd,
  title: `чат ${id}`,
  overrides: {},
  status: 'idle',
  badge: false,
  ...patch
})
const session = (n: number): SessionSummary => ({
  id: `s${n}`,
  title: `разговор ${n}`,
  firstMessage: `первое сообщение ${n}`,
  updatedAt: 1_700_000_000_000 - n * 60_000
})
const project = (cwd: string, patch: Partial<SidebarProject> = {}): SidebarProject => ({
  key: cwd.toLowerCase(),
  cwd,
  name: cwd.split('\\').pop() ?? cwd,
  collapsed: false,
  chats: [],
  past: [],
  ...patch
})

let host: HTMLDivElement
let root: Root
const spies = {
  onActivate: vi.fn(),
  onClose: vi.fn(),
  onNewChat: vi.fn(),
  onOpenPast: vi.fn(),
  onToggleProject: vi.fn(),
  onForget: vi.fn(),
  onRetryPast: vi.fn(),
  onTogglePast: vi.fn(),
  onRenameChat: vi.fn(),
  onRenamePast: vi.fn(),
  onMoveChat: vi.fn(),
  onMoveProject: vi.fn()
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  for (const spy of Object.values(spies)) spy.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete (window as { qclod?: unknown }).qclod
})

async function mount(projects: SidebarProject[], patch: Partial<SidebarProps> = {}): Promise<void> {
  await act(async () => {
    root.render(createElement(Sidebar, { projects, activeTabId: 'a', paneTabIds: ['a'], ...spies, ...patch }))
  })
}

const q = <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = document): T | null =>
  within.querySelector<T>(selector)
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)]
const row = (id: string): HTMLElement => q(`[data-tab="${id}"]`)!
const field = (): HTMLInputElement | null => q<HTMLInputElement>('[data-testid="tab-rename"]')

async function fire(el: Element | Window, event: Event): Promise<Event> {
  await act(async () => {
    el.dispatchEvent(event)
  })
  return event
}
const key = (k: string, init: KeyboardEventInit = {}): KeyboardEvent =>
  new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
const mouse = (type: string, init: MouseEventInit = {}): MouseEvent =>
  new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
/** A drag event jsdom can carry: a mouse event with the transfer React reads. */
function drag(type: string, clientY = 0): MouseEvent {
  const event = mouse(type, { clientY })
  Object.defineProperty(event, 'dataTransfer', {
    value: { setData: () => undefined, types: [], effectAllowed: 'none', dropEffect: 'none' }
  })
  return event
}
/** Gives a row a height, so its upper half is not its lower one. */
function sized(el: HTMLElement, top: number, height: number): void {
  el.getBoundingClientRect = () => ({ top, height, left: 0, width: 200, bottom: top + height, right: 200, x: 0, y: top, toJSON: () => ({}) })
}
const menuItems = (): string[] => all('[data-testid="sidebar-menu"] [role="menuitem"]').map((el) => el.textContent ?? '')
const menuItem = (id: string): HTMLButtonElement => q<HTMLButtonElement>(`[data-testid="sidebar-menu"] [data-id="${id}"]`)!

const two = (): SidebarProject[] => [
  project('C:\\a', { chats: [chat('a', 'C:\\a'), chat('b', 'C:\\a'), chat('c', 'C:\\a')] }),
  project('C:\\b', { chats: [chat('d', 'C:\\b')] })
]

describe('Sidebar: прошлые чаты скрыты по умолчанию', () => {
  const withPast = (past: SidebarProject['past']): SidebarProject[] => [project('C:\\a', { chats: [chat('a', 'C:\\a')], past })]

  test('без настройки — ни подзаголовка, ни строк, ни «Показать ещё»', async () => {
    await mount(withPast([1, 2, 3, 4, 5, 6, 7].map(session)))
    expect(q('[data-testid="sidebar-past-head"]')).toBeNull()
    expect(all('[data-testid="sidebar-session"]')).toHaveLength(0)
    expect(q('[data-testid="sidebar-more"]')).toBeNull()
    expect(host.textContent).not.toContain('Прошлые')
    // The open chats stay.
    expect(all('[data-testid="tab"]')).toHaveLength(1)
  })

  test('без настройки чтение и его ошибка тоже молчат', async () => {
    await mount(withPast('loading'))
    expect(host.textContent).not.toContain('Загружаю')
    await mount(withPast({ error: 'нет доступа' }))
    expect(host.textContent).not.toContain('Не удалось прочитать историю')
  })

  test('с настройкой — как раньше: подзаголовок, пять строк, «Показать ещё»', async () => {
    await mount(withPast([1, 2, 3, 4, 5, 6, 7].map(session)), { showPast: true })
    expect(q('[data-testid="sidebar-past-head"]')?.textContent).toBe('Прошлые')
    expect(all('[data-testid="sidebar-session"]')).toHaveLength(5)
    await fire(q('[data-testid="sidebar-more"]')!, mouse('click'))
    expect(all('[data-testid="sidebar-session"]')).toHaveLength(7)
  })

  test('меню проекта переключает прошлые: «Показать» выключенным, «Скрыть» включённым', async () => {
    await mount(withPast([session(1)]))
    await fire(q('[data-testid="project-menu"]')!, mouse('click'))
    expect(menuItem('past').textContent).toBe('Показать прошлые чаты')
    await fire(menuItem('past'), mouse('click'))
    expect(spies.onTogglePast).toHaveBeenCalledWith(true)
    expect(q('[data-testid="sidebar-menu"]')).toBeNull()

    await mount(withPast([session(1)]), { showPast: true })
    await fire(q('[data-testid="project-menu"]')!, mouse('click'))
    expect(menuItem('past').textContent).toBe('Скрыть прошлые чаты')
    await fire(menuItem('past'), mouse('click'))
    expect(spies.onTogglePast).toHaveBeenLastCalledWith(false)
  })
})

describe('Sidebar: подробности в строках чатов', () => {
  const accounts = {
    accounts: [
      { id: 'main', name: 'Основная', main: true, loggedIn: true },
      { id: 'work', name: 'Работа', main: false, loggedIn: true }
    ],
    defaultId: 'main',
    switchOnLimit: false
  }
  const detailed = (): SidebarProject[] => [
    project('C:\\a', {
      chats: [chat('a', 'C:\\a', { accountId: 'work', remote: { state: 'on' }, badge: true })],
      remote: { hostId: 'h1', label: 'мой сервер', color: 'accent' }
    }),
    project('C:\\b', { chats: [chat('d', 'C:\\b', { accountId: 'work', remote: { state: 'on' } })] })
  ]

  beforeEach(() => {
    ;(window as { qclod?: unknown }).qclod = {
      accounts: { onChanged: () => () => undefined, get: async () => accounts }
    }
  })

  test('выключены (по умолчанию): точка состояния, название, значок непрочитанного, крестик — и всё', async () => {
    await mount(detailed())
    expect(q('[data-testid="tab-account"]')).toBeNull()
    expect(q('[data-testid="tab-remote"]')).toBeNull()
    expect(q('[data-testid="project-remote"]')).toBeNull()
    const a = row('a')
    expect(q('.tab-status', a)).not.toBeNull()
    expect(q('.tab-title', a)?.textContent).toBe('чат a')
    expect(q('[data-testid="tab-badge"]', a)).not.toBeNull()
    expect(q('.tab-close', a)).not.toBeNull()
    expect([...a.children].map((el) => el.className.split(' ')[0])).toEqual(['tab-status', 'tab-title', 'tab-badge', 'tab-close'])
  })

  test('выключены: учётка, Remote Control и сервер остаются в подсказке', async () => {
    await mount(detailed())
    // A server chat's account is the server's; the local one names its own.
    expect(row('a').title).toContain('Сервер: мой сервер')
    expect(row('a').title).toContain('Remote Control:')
    expect(row('d').title).toContain('Учётка: Работа')
    expect(q('[data-testid="project"]')!.title).toContain('Сервер: мой сервер')
  })

  test('включены — сегодняшняя строка: слово учётки, телефон, чип сервера', async () => {
    await mount(detailed(), { details: true })
    expect(q('[data-testid="tab-account"]', row('d'))?.textContent).toBe('Работа')
    expect(q('[data-testid="tab-remote"]', row('d'))?.getAttribute('data-state')).toBe('on')
    expect(q('[data-testid="project-remote"]')?.textContent).toBe('мой сервер')
    expect(q('[data-testid="project"]')!.title).toBe('C:\\a')
  })
})

describe('Sidebar: переименование в строке', () => {
  const start = async (id = 'a'): Promise<HTMLInputElement> => {
    await fire(q('.tab-title', row(id))!, mouse('dblclick'))
    return field()!
  }

  test('двойной щелчок по названию — поле с названием, выделенным целиком, в фокусе', async () => {
    await mount(two())
    const input = await start()
    expect(input.value).toBe('чат a')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'чат a'.length])
    expect(input.maxLength).toBe(MAX_TITLE)
    expect(input.getAttribute('aria-label')).toBe('Название чата')
    // The row does not drag while its title is typed over, and the double click opened nothing.
    expect(row('a').getAttribute('draggable')).toBe('false')
    expect(q('.tab-title', row('a'))).toBeNull()
  })

  test('Enter сохраняет', async () => {
    await mount(two())
    const input = await start()
    input.value = '  Релиз 1.1.0 '
    await fire(input, key('Enter'))
    expect(spies.onRenameChat.mock.calls).toEqual([['a', 'Релиз 1.1.0']])
    expect(field()).toBeNull()
    expect(q('.tab-title', row('a'))).not.toBeNull()
  })

  test('Escape отменяет: ничего не сохранено, поле закрыто', async () => {
    await mount(two())
    const input = await start()
    input.value = 'передумал'
    const esc = await fire(input, key('Escape'))
    expect(spies.onRenameChat).not.toHaveBeenCalled()
    expect(field()).toBeNull()
    // The key was the field's: nothing behind it stops the agent.
    expect(esc.defaultPrevented).toBe(true)
  })

  test('уход фокуса сохраняет', async () => {
    await mount(two())
    const input = await start()
    input.value = 'по блюру'
    await act(async () => input.blur())
    expect(spies.onRenameChat.mock.calls).toEqual([['a', 'по блюру']])
    expect(field()).toBeNull()
  })

  test('пусто — назад к автоматическому названию (пустая строка уходит в main)', async () => {
    await mount(two())
    const input = await start()
    input.value = '   '
    await fire(input, key('Enter'))
    expect(spies.onRenameChat.mock.calls).toEqual([['a', '']])
  })

  test('название не тронуто — ничего не сохраняется, своим оно не становится', async () => {
    await mount(two())
    await fire(await start(), key('Enter'))
    const again = await start()
    await act(async () => again.blur())
    expect(field()).toBeNull()
    expect(spies.onRenameChat).not.toHaveBeenCalled()
  })

  test('Enter сохраняет один раз, хотя поле следом теряет фокус', async () => {
    await mount(two())
    const input = await start()
    input.value = 'один раз'
    await fire(input, key('Enter'))
    await fire(input, new FocusEvent('focusout', { bubbles: true }))
    expect(spies.onRenameChat).toHaveBeenCalledTimes(1)
  })

  test('клавиши и щелчки в поле — его собственные: чат не открывается и не закрывается', async () => {
    await mount(two())
    const input = await start('b')
    await fire(input, mouse('click'))
    await fire(input, mouse('mousedown', { button: 1 }))
    await fire(input, key(' '))
    await fire(input, key('ArrowUp', { altKey: true }))
    expect(spies.onActivate).not.toHaveBeenCalledWith('b')
    expect(spies.onClose).not.toHaveBeenCalled()
    expect(spies.onMoveChat).not.toHaveBeenCalled()
  })

  test('F2 на строке в фокусе', async () => {
    await mount(two())
    row('b').focus()
    await fire(row('b'), key('F2'))
    expect(field()?.value).toBe('чат b')
  })

  test('F2 из поля ввода чата переименовывает активный чат; из диалога и чужого поля — нет', async () => {
    await mount(two(), { activeTabId: 'c' })
    const composer = document.createElement('textarea')
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const inDialog = document.createElement('textarea')
    const other = document.createElement('input')
    dialog.append(inDialog)
    document.body.append(composer, dialog, other)

    await fire(inDialog, key('F2'))
    await fire(other, key('F2'))
    await fire(composer, key('F2', { ctrlKey: true }))
    expect(field()).toBeNull()

    await fire(composer, key('F2'))
    expect(field()?.value).toBe('чат c')
    for (const el of [composer, dialog, other]) el.remove()
  })

  test('без onRenameChat строка не переименовывается', async () => {
    await mount(two(), { onRenameChat: undefined })
    await fire(q('.tab-title', row('a'))!, mouse('dblclick'))
    await fire(row('a'), key('F2'))
    expect(field()).toBeNull()
  })
})

describe('Sidebar: меню по правой кнопке', () => {
  test('чат: пункты, «Переименовать» открывает поле', async () => {
    await mount(two())
    const event = await fire(row('b'), mouse('contextmenu', { clientX: 40, clientY: 60 }))
    expect(event.defaultPrevented).toBe(true)
    expect(q('[data-testid="sidebar-menu"]')?.getAttribute('role')).toBe('menu')
    expect(menuItems()).toEqual([
      'ПереименоватьF2',
      'ВышеAlt+Вверх',
      'НижеAlt+Вниз',
      'Закрыть',
      'Закрыть остальные в проекте'
    ])
    // The first row has the focus: the keyboard is in the menu.
    expect(document.activeElement).toBe(menuItem('rename'))

    await fire(menuItem('rename'), mouse('click'))
    expect(q('[data-testid="sidebar-menu"]')).toBeNull()
    expect(field()?.value).toBe('чат b')
    expect(document.activeElement).toBe(field())
  })

  test('чат: «Выше» и «Ниже» двигают на шаг, у края пункт выключен', async () => {
    await mount(two())
    await fire(row('a'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('up').disabled).toBe(true)
    expect(menuItem('down').disabled).toBe(false)
    await fire(menuItem('down'), mouse('click'))
    expect(spies.onMoveChat.mock.calls).toEqual([['a', 'c']])

    await fire(row('c'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('down').disabled).toBe(true)
    await fire(menuItem('up'), mouse('click'))
    expect(spies.onMoveChat).toHaveBeenLastCalledWith('c', 'b')
  })

  test('чат: «Закрыть» и «Закрыть остальные в проекте» — только чаты своего проекта', async () => {
    await mount(two())
    await fire(row('b'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    await fire(menuItem('close-others'), mouse('click'))
    expect(spies.onClose.mock.calls).toEqual([['a'], ['c']])

    spies.onClose.mockClear()
    await fire(row('b'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    await fire(menuItem('close'), mouse('click'))
    expect(spies.onClose.mock.calls).toEqual([['b']])

    // The only chat of its project has no others to close.
    await fire(row('d'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('close-others').disabled).toBe(true)
  })

  test('стрелки ходят по пунктам мимо выключенных, Escape закрывает и возвращает фокус строке', async () => {
    await mount(two())
    row('a').focus()
    await fire(row('a'), mouse('contextmenu'))
    const menu = q('[data-testid="sidebar-menu"]')!
    // «Выше» is off for the first chat: down from «Переименовать» lands on «Ниже».
    await fire(menu, key('ArrowDown'))
    expect(document.activeElement).toBe(menuItem('down'))
    await fire(menu, key('End'))
    expect(document.activeElement).toBe(menuItem('close-others'))
    await fire(menu, key('ArrowDown'))
    expect(document.activeElement).toBe(menuItem('rename'))

    const esc = await fire(menu, key('Escape'))
    expect(esc.defaultPrevented).toBe(true)
    expect(q('[data-testid="sidebar-menu"]')).toBeNull()
    expect(document.activeElement).toBe(row('a'))
  })

  test('щелчок мимо закрывает меню', async () => {
    await mount(two())
    await fire(row('a'), mouse('contextmenu', { clientX: 5, clientY: 5 }))
    await fire(document.body, mouse('mousedown'))
    expect(q('[data-testid="sidebar-menu"]')).toBeNull()
  })

  test('проект: «…» есть всегда; «Убрать из списка» включён только без открытых чатов', async () => {
    await mount([project('C:\\a', { chats: [chat('a', 'C:\\a')] }), project('C:\\b')])
    const buttons = all('[data-testid="project-menu"]')
    expect(buttons).toHaveLength(2)

    await fire(buttons[0]!, mouse('click'))
    expect(menuItems()).toEqual([
      'Новый чат',
      'ВышеAlt+Вверх',
      'НижеAlt+Вниз',
      'Свернуть',
      'Показать прошлые чаты',
      'Убрать из списка'
    ])
    expect(q<HTMLButtonElement>('[data-testid="project-forget"]')!.disabled).toBe(true)
    await fire(q('[data-testid="project-forget"]')!, mouse('click'))
    expect(spies.onForget).not.toHaveBeenCalled()
    await fire(q('[data-testid="sidebar-menu"]')!, key('Escape'))

    await fire(buttons[1]!, mouse('click'))
    expect(q<HTMLButtonElement>('[data-testid="project-forget"]')!.disabled).toBe(false)
    await fire(q('[data-testid="project-forget"]')!, mouse('click'))
    expect(spies.onForget.mock.calls).toEqual([['C:\\b', undefined]])
  })

  test('проект: правая кнопка на строке — то же меню; «Новый чат», «Свернуть»/«Развернуть», порядок', async () => {
    await mount([project('C:\\a', { chats: [chat('a', 'C:\\a')] }), project('C:\\b', { collapsed: true })])
    const rows = all('[data-testid="project"]')
    await fire(rows[0]!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    await fire(menuItem('new-chat'), mouse('click'))
    expect(spies.onNewChat.mock.calls).toEqual([['C:\\a', undefined]])

    await fire(rows[0]!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('fold').textContent).toBe('Свернуть')
    await fire(menuItem('fold'), mouse('click'))
    expect(spies.onToggleProject.mock.calls).toEqual([['C:\\a', true, undefined]])

    await fire(rows[1]!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('fold').textContent).toBe('Развернуть')
    expect(menuItem('down').disabled).toBe(true)
    await fire(menuItem('up'), mouse('click'))
    expect(spies.onMoveProject.mock.calls).toEqual([['c:\\b', 'c:\\a']])
  })

  test('прошлый разговор: «Открыть» и «Переименовать» — поле в строке, Enter пишет название', async () => {
    const projects = [project('C:\\a', { chats: [chat('a', 'C:\\a')], past: [session(1), session(2)] })]
    await mount(projects, { showPast: true })
    const past = all('[data-testid="sidebar-session"]')
    await fire(past[1]!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItems()).toEqual(['Открыть', 'ПереименоватьF2'])
    await fire(menuItem('open'), mouse('click'))
    expect(spies.onOpenPast).toHaveBeenCalledWith('C:\\a', session(2), undefined)

    await fire(all('[data-testid="sidebar-session"]')[1]!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    await fire(menuItem('rename'), mouse('click'))
    const input = q<HTMLInputElement>('[data-testid="past-rename"]')!
    expect(input.value).toBe('разговор 2')
    expect(document.activeElement).toBe(input)
    input.value = 'Про релиз'
    await fire(input, key('Enter'))
    expect(spies.onRenamePast.mock.calls).toEqual([['C:\\a', session(2), 'Про релиз']])
    expect(q('[data-testid="past-rename"]')).toBeNull()
    // The row is a button again, with its time.
    expect(all('[data-testid="sidebar-session"]')[1]!.querySelector('.past-when')).not.toBeNull()
  })

  test('прошлый разговор: пустое или прежнее название ничего не пишет; на сервере пункт выключен', async () => {
    const projects = [project('C:\\a', { past: [session(1)] })]
    await mount(projects, { showPast: true })
    for (const value of ['  ', 'разговор 1']) {
      await fire(q('[data-testid="sidebar-session"]')!, key('F2'))
      const input = q<HTMLInputElement>('[data-testid="past-rename"]')!
      input.value = value
      await fire(input, key('Enter'))
    }
    expect(spies.onRenamePast).not.toHaveBeenCalled()

    await mount([project('C:\\a', { past: [session(1)], remote: { hostId: 'h1', label: 'сервер', color: 'accent' } })], {
      showPast: true
    })
    await fire(q('[data-testid="sidebar-session"]')!, mouse('contextmenu', { clientX: 5, clientY: 5 }))
    expect(menuItem('rename').disabled).toBe(true)
  })
})

describe('Sidebar: порядок чатов и проектов', () => {
  test('Alt+Вверх / Alt+Вниз на строке чата двигают его на шаг; у края — никуда', async () => {
    await mount(two())
    row('b').focus()
    const up = await fire(row('b'), key('ArrowUp', { altKey: true }))
    expect(up.defaultPrevented).toBe(true)
    await fire(row('b'), key('ArrowDown', { altKey: true }))
    await fire(row('a'), key('ArrowUp', { altKey: true }))
    await fire(row('c'), key('ArrowDown', { altKey: true }))
    // The only chat of its project has nowhere to go.
    await fire(row('d'), key('ArrowUp', { altKey: true }))
    expect(spies.onMoveChat.mock.calls).toEqual([
      ['b', 'a'],
      ['b', null]
    ])
    // Without Alt the arrows are not the sidebar's.
    await fire(row('b'), key('ArrowUp'))
    expect(spies.onMoveChat).toHaveBeenCalledTimes(2)
  })

  test('переставленная с клавиатуры строка остаётся в фокусе', async () => {
    const projects = two()
    await mount(projects)
    row('b').focus()
    await fire(row('b'), key('ArrowUp', { altKey: true }))
    ;(document.activeElement as HTMLElement).blur()
    const [first, ...rest] = projects
    const [a, b, c] = first!.chats
    await mount([{ ...first!, chats: [b!, a!, c!] }, ...rest])
    expect(all('[data-testid="tab"]').map((el) => el.dataset['tab'])).toEqual(['b', 'a', 'c', 'd'])
    expect(document.activeElement).toBe(row('b'))
  })

  test('Alt+Вверх / Alt+Вниз на кнопке проекта двигают проект', async () => {
    await mount(two())
    const toggles = all('[data-testid="project-toggle"]')
    await fire(toggles[1]!, key('ArrowUp', { altKey: true }))
    await fire(toggles[0]!, key('ArrowDown', { altKey: true }))
    await fire(toggles[0]!, key('ArrowUp', { altKey: true }))
    expect(spies.onMoveProject.mock.calls).toEqual([
      ['c:\\b', 'c:\\a'],
      ['c:\\a', null]
    ])
  })

  test('Enter на строке чата открывает его', async () => {
    await mount(two())
    await fire(row('b'), key('Enter'))
    expect(spies.onActivate.mock.calls).toEqual([['b']])
  })

  test('чат тащат внутри проекта: линия показывает место, отпускание переставляет', async () => {
    await mount(two())
    sized(row('a'), 0, 28)
    await fire(row('c'), drag('dragstart'))

    // Upper half of the first row: before it.
    const over = await fire(row('a'), drag('dragover', 4))
    expect(over.defaultPrevented).toBe(true)
    expect(row('a').classList.contains('is-drop-before')).toBe(true)

    // Lower half: after it, which is before the next one.
    await fire(row('a'), drag('dragover', 20))
    expect(row('a').classList.contains('is-drop-before')).toBe(false)
    expect(row('b').classList.contains('is-drop-before')).toBe(true)

    await fire(row('a'), drag('drop', 20))
    expect(spies.onMoveChat.mock.calls).toEqual([['c', 'b']])
    expect(all('.is-drop-before, .is-drop-after')).toHaveLength(0)
  })

  test('чат в конец своего проекта — линия под последней строкой', async () => {
    await mount(two())
    await fire(row('a'), drag('dragstart'))
    // jsdom's rows have no height: every point is the lower half.
    await fire(row('c'), drag('dragover'))
    expect(row('c').classList.contains('is-drop-after')).toBe(true)
    await fire(row('c'), drag('drop'))
    expect(spies.onMoveChat.mock.calls).toEqual([['a', null]])
  })

  test('на своё место чат не встаёт: линии нет, отпускание ничего не меняет', async () => {
    await mount(two())
    await fire(row('b'), drag('dragstart'))
    await fire(row('a'), drag('dragover'))
    expect(all('.is-drop-before, .is-drop-after')).toHaveLength(0)
    await fire(row('a'), drag('drop'))
    expect(spies.onMoveChat).not.toHaveBeenCalled()
  })

  test('в чужой проект чат не тащится: строка там его не принимает', async () => {
    await mount(two())
    await fire(row('a'), drag('dragstart'))
    const over = await fire(row('d'), drag('dragover'))
    expect(over.defaultPrevented).toBe(false)
    expect(all('.is-drop-before, .is-drop-after')).toHaveLength(0)
    await fire(row('d'), drag('drop'))
    expect(spies.onMoveChat).not.toHaveBeenCalled()
    expect(spies.onMoveProject).not.toHaveBeenCalled()
  })

  test('перетаскивание чата несёт то же, что ждут панели сплита', async () => {
    await mount(two())
    const set = vi.fn()
    const event = mouse('dragstart')
    Object.defineProperty(event, 'dataTransfer', { value: { setData: set, types: [], effectAllowed: 'none' } })
    await fire(row('a'), event)
    expect(set.mock.calls).toEqual([
      ['application/x-qclod-chat', 'a'],
      ['application/x-qclod-in-row', '1']
    ])
  })

  test('проект тащат за его строку: линия над проектом, отпускание переставляет', async () => {
    await mount(two())
    const rows = all('[data-testid="project"]')
    const groups = all('.project-group')
    sized(groups[0]!, 0, 100)
    await fire(rows[1]!, drag('dragstart'))
    const over = await fire(row('a'), drag('dragover', 10))
    expect(over.defaultPrevented).toBe(true)
    expect(groups[0]!.classList.contains('is-drop-before')).toBe(true)
    await fire(row('a'), drag('drop', 10))
    expect(spies.onMoveProject.mock.calls).toEqual([['c:\\b', 'c:\\a']])
    expect(spies.onMoveChat).not.toHaveBeenCalled()
    expect(all('.is-drop-before, .is-drop-after')).toHaveLength(0)
  })

  test('брошенное перетаскивание убирает линию', async () => {
    await mount(two())
    await fire(row('a'), drag('dragstart'))
    await fire(row('c'), drag('dragover'))
    expect(all('.is-drop-after')).toHaveLength(1)
    await fire(row('a'), drag('dragend'))
    expect(all('.is-drop-before, .is-drop-after')).toHaveLength(0)
    // Nothing is being dragged any more.
    const over = await fire(row('c'), drag('dragover'))
    expect(over.defaultPrevented).toBe(false)
  })
})
