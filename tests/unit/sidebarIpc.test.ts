import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
    on: (channel: string, fn: Handler) => handlers.set(channel, fn)
  },
  dialog: {},
  BrowserWindow: class {},
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  nativeImage: { createFromBuffer: vi.fn() }
}))

import { registerAgentIpc, type AgentIpcDeps } from '@main/agentIpc'
import { CHANNELS } from '@shared/channels'
import { LayoutStore } from '@main/store/layoutStore'
import type { LayoutState, TabState } from '@shared/types'

// 1.1.0: what the sidebar may ask of main — a chat's place, a project's place, a past conversation's title.

let dir = ''
let layout: LayoutStore
let tabs: TabState[] = []
const moves: Array<[string, string | null]> = []
const tabRenames: Array<[string, string]> = []
const sessionRenames: Array<[string, string, string]> = []
let renameFails = false

const tab = (id: string, cwd: string, patch: Partial<TabState> = {}): TabState => ({
  id,
  cwd,
  title: id,
  overrides: {},
  status: 'idle',
  badge: false,
  ...patch
})

const call = (channel: string, ...args: unknown[]): unknown => handlers.get(channel)!({}, ...args)

function register(patch: Partial<AgentIpcDeps> = {}): void {
  handlers.clear()
  registerAgentIpc({
    getWindow: () => null,
    controller: {
      list: () => tabs,
      setPanes: async () => undefined,
      move: (id: string, beforeId: string | null) => {
        moves.push([id, beforeId])
        return true
      },
      rename: (id: string, title: string) => {
        tabRenames.push([id, title])
        return tabs.find((t) => t.id === id)
      }
    },
    manager: { get: () => undefined },
    broker: { cancelTab: () => undefined },
    layout,
    history: { list: async () => [] },
    renameSession: async (sessionId: string, title: string, cwd: string) => {
      sessionRenames.push([sessionId, title, cwd])
      if (renameFails) throw new Error('запись не найдена')
    },
    knownServer: (hostId: string) => hostId === 'srv1',
    rememberDefault: () => undefined,
    resolver: { forget: () => undefined },
    getEditorCommand: () => '',
    userData: tmpdir(),
    ...patch
  } as unknown as AgentIpcDeps)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qclod-sidebar-ipc-'))
  layout = new LayoutStore(dir, () => undefined)
  tabs = []
  moves.length = 0
  tabRenames.length = 0
  sessionRenames.length = 0
  renameFails = false
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('tabs:move', () => {
  test('два id или id и null доходят до контроллера', () => {
    register()
    expect(call(CHANNELS.tabsMove, 'a', 'b')).toBe(true)
    expect(call(CHANNELS.tabsMove, 'a', null)).toBe(true)
    expect(moves).toEqual([
      ['a', 'b'],
      ['a', null]
    ])
  })

  test('не id — false, контроллер не спрошен', () => {
    register()
    const bad: unknown[][] = [
      [5, 'b'],
      [null, 'b'],
      ['', 'b'],
      ['a', undefined],
      ['a', 7],
      ['a', ''],
      ['a', { id: 'b' }],
      ['a/../b', null],
      ['a', 'b\\c'],
      ['x'.repeat(201), null],
      [['a'], null]
    ]
    for (const args of bad) expect(call(CHANNELS.tabsMove, ...args), JSON.stringify(args)).toBe(false)
    expect(moves).toEqual([])
  })
})

describe('projects:move', () => {
  const names = (l: LayoutState): string[] => l.projects.map((p) => p.cwd)

  test('проект встаёт перед другим или в конец; ответ — раскладка', () => {
    register()
    for (const cwd of ['C:\\A', 'C:\\B', 'C:\\C']) layout.addProject(cwd)
    expect(names(call(CHANNELS.projectMove, 'c:\\c', 'c:\\a') as LayoutState)).toEqual(['C:\\C', 'C:\\A', 'C:\\B'])
    expect(names(call(CHANNELS.projectMove, 'c:\\c', null) as LayoutState)).toEqual(['C:\\A', 'C:\\B', 'C:\\C'])
  })

  test('папка открытого чата, которой ещё нет в раскладке, сохраняется при первом переносе', () => {
    register()
    layout.addProject('C:\\A')
    tabs = [tab('t1', 'D:\\new'), tab('t2', '/srv/p', { server: { hostId: 'srv1' } })]
    const after = call(CHANNELS.projectMove, 'd:\\new', 'c:\\a') as LayoutState
    expect(after.projects).toEqual([
      { cwd: 'D:\\new', collapsed: false },
      { cwd: 'C:\\A', collapsed: false },
      { cwd: '/srv/p', collapsed: false, hostId: 'srv1' }
    ])
    // A server's project moves by its own key.
    expect(names(call(CHANNELS.projectMove, 'srv1:/srv/p', 'd:\\new') as LayoutState)).toEqual(['/srv/p', 'D:\\new', 'C:\\A'])
  })

  test('мусор и чужие ключи ничего не меняют', () => {
    register()
    layout.addProject('C:\\A')
    layout.addProject('C:\\B')
    const before = layout.get()
    const bad: unknown[][] = [
      [5, null],
      ['', null],
      [null, 'c:\\a'],
      ['c:\\b', undefined],
      ['c:\\b', 7],
      ['c:\\b', ''],
      ['c:\\b', { key: 'c:\\a' }],
      ['c:\\нет', 'c:\\a'],
      ['c:\\b', 'c:\\нет'],
      ['x'.repeat(5000), null]
    ]
    for (const args of bad) expect(call(CHANNELS.projectMove, ...args), JSON.stringify(args)).toEqual(before)
    expect(layout.get()).toEqual(before)
  })
})

describe('projects:renameSession', () => {
  test('известная папка, id и чистое название — пишется в запись разговора', async () => {
    register()
    layout.addProject('C:\\A')
    expect(await call(CHANNELS.projectRenameSession, 'c:/a/', 's1', '  Новое \n имя ')).toBe(true)
    // The folder as the project spells it, the title as one clean line.
    expect(sessionRenames).toEqual([['s1', 'Новое имя', 'C:\\A']])
  })

  test('папка, которую окно выдумало, — false', async () => {
    register()
    layout.addProject('C:\\A')
    expect(await call(CHANNELS.projectRenameSession, 'C:\\Windows', 's1', 'имя')).toBe(false)
    expect(await call(CHANNELS.projectRenameSession, 5, 's1', 'имя')).toBe(false)
    expect(sessionRenames).toEqual([])
  })

  test('негодный id или название — false, ничего не пишется', async () => {
    register()
    layout.addProject('C:\\A')
    const bad: unknown[][] = [
      ['C:\\A', '', 'имя'],
      ['C:\\A', '../../x', 'имя'],
      ['C:\\A', 'a\\b', 'имя'],
      ['C:\\A', 7, 'имя'],
      ['C:\\A', 'x'.repeat(201), 'имя'],
      ['C:\\A', 's1', ''],
      ['C:\\A', 's1', '   '],
      ['C:\\A', 's1', 42],
      ['C:\\A', 's1', null],
      ['C:\\A', 's1', 'я'.repeat(201)]
    ]
    for (const args of bad) expect(await call(CHANNELS.projectRenameSession, ...args), JSON.stringify(args)).toBe(false)
    expect(sessionRenames).toEqual([])
  })

  test('разговор на сервере не переименовывается: у реле такого нет', async () => {
    register()
    layout.addProject('/srv/p', 'srv1')
    expect(await call(CHANNELS.projectRenameSession, '/srv/p', 's1', 'имя', 'srv1')).toBe(false)
    expect(await call(CHANNELS.projectRenameSession, '/srv/p', 's1', 'имя', 5)).toBe(false)
    expect(sessionRenames).toEqual([])
  })

  test('запись не нашлась — false, без исключения в окно', async () => {
    register()
    layout.addProject('C:\\A')
    renameFails = true
    expect(await call(CHANNELS.projectRenameSession, 'C:\\A', 's1', 'имя')).toBe(false)
  })

  test('разговор открыт в чате — переименовывается чат, он и пишет в запись', async () => {
    register()
    layout.addProject('C:\\A')
    tabs = [tab('t1', 'C:\\A', { lastSessionId: 's1' })]
    expect(await call(CHANNELS.projectRenameSession, 'C:\\A', 's1', 'имя')).toBe(true)
    expect(tabRenames).toEqual([['t1', 'имя']])
    expect(sessionRenames).toEqual([])
  })

  test('без способа писать в запись — false', async () => {
    register({ renameSession: undefined } as Partial<AgentIpcDeps>)
    layout.addProject('C:\\A')
    expect(await call(CHANNELS.projectRenameSession, 'C:\\A', 's1', 'имя')).toBe(false)
  })
})
