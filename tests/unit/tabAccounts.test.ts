import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeSdk } from '../fixtures/fake-sdk/index.mjs'
import { TabController, type TabAccounts } from '../../src/main/tabs/TabController'
import { AgentSessionManager } from '../../src/main/agent/AgentSessionManager'
import type { AgentDriver, DriverOptions } from '../../src/main/agent/driver'
import { TABS_FILE } from '../../src/main/store/tabsStore'
import { LayoutStore } from '../../src/main/store/layoutStore'
import { MAIN_ACCOUNT_ID } from '../../src/shared/accounts'
import type { RibbonEvent } from '../../src/shared/types'

// Учётки: a chat's account — its process's CLAUDE_CONFIG_DIR, tabs.json, the move to another one.

let store = ''
let project = ''

beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'qclod-acc-tabs-'))
  project = mkdtempSync(join(tmpdir(), 'qclod-acc-p-'))
})
afterEach(() => {
  for (const dir of [store, project]) rmSync(dir, { recursive: true, force: true })
})

const DIRS: Record<string, string> = { work: 'C:/profiles/work', home: 'C:/profiles/home' }

function make(opts: { defaultId?: string; copyOk?: boolean } = {}) {
  const starts: DriverOptions[] = []
  const ribbon: RibbonEvent[] = []
  const copies: Array<[string, string, string, string]> = []
  const sessionUps: Array<{ carried: number; clean?: boolean }> = []
  const personActed = vi.fn()
  const accounts: TabAccounts = {
    has: (id) => id === MAIN_ACCOUNT_ID || id in DIRS,
    defaultId: () => opts.defaultId ?? MAIN_ACCOUNT_ID,
    configDir: (id) => (id && DIRS[id]) || null,
    copyConversation: (sessionId, cwd, from, to) => {
      copies.push([sessionId, cwd, from, to])
      return opts.copyOk !== false
    },
    name: (id) => (id === 'work' ? 'Работа' : id === 'home' ? 'Дом' : 'Основная')
  }
  const manager = new AgentSessionManager({
    getAgentPath: () => 'claude',
    resolveAgent: () => 'C:/bin/claude.exe',
    askPermission: async () => ({ behavior: 'deny' as const }),
    createDriver: (o) => {
      starts.push(o)
      return createFakeSdk({ steps: [], sessionId: 'sess-1' }) as unknown as AgentDriver
    }
  })
  const controller = new TabController({
    manager,
    accounts,
    autonomy: {
      tabAdded: () => undefined,
      tabClosed: () => undefined,
      sessionAdopted: () => undefined,
      sessionUp: (_id, _s, carried, clean) => sessionUps.push({ carried, ...(clean ? { clean } : {}) }),
      personActed
    },
    storeDir: store,
    layout: new LayoutStore(store, () => undefined),
    defaultCwd: project,
    getDefaults: () => ({}),
    history: { list: async () => [], transcript: async () => [] },
    onChanged: () => undefined,
    onRibbon: (e) => ribbon.push(e),
    onPanel: () => undefined,
    onStatus: () => undefined,
    onCommands: () => undefined
  })
  const notices = (): string[] =>
    ribbon.flatMap((e) => e.changes.flatMap((c) => (c.kind === 'append' && c.item.kind === 'notice' ? [c.item.text] : [])))
  return { controller, manager, starts, copies, sessionUps, personActed, notices }
}

const stored = (): Array<Record<string, unknown>> => JSON.parse(readFileSync(join(store, TABS_FILE), 'utf8'))

describe('TabController: учётки', () => {
  test('новый чат — учётка по умолчанию; её процесс получает CLAUDE_CONFIG_DIR профиля', async () => {
    const h = make({ defaultId: 'work' })
    const tab = h.controller.create(project)
    await h.controller.whenSettled()
    expect(tab.accountId).toBe('work')
    expect(h.starts.at(-1)!.configDir).toBe(DIRS['work'])
    expect(stored()[0]!['accountId']).toBe('work')
  })

  test('«Основная» — без переменной и без поля в tabs.json', async () => {
    const h = make()
    const tab = h.controller.create(project)
    await h.controller.whenSettled()
    expect(tab.accountId).toBeUndefined()
    expect(h.starts.at(-1)!.configDir).toBeUndefined()
    expect(stored()[0]).not.toHaveProperty('accountId')
  })

  test('явная учётка нового чата (Ctrl+K «Новый чат с учёткой …»)', async () => {
    const h = make()
    const tab = h.controller.create(project, {}, undefined, undefined, undefined, 'home')
    await h.controller.whenSettled()
    expect(tab.accountId).toBe('home')
    expect(h.starts.at(-1)!.configDir).toBe(DIRS['home'])
  })

  test('учётка восстанавливается из tabs.json; удалённая — снова «Основная»', async () => {
    writeFileSync(
      join(store, TABS_FILE),
      JSON.stringify([
        { id: 't1', cwd: project, title: 'a', overrides: {}, accountId: 'work' },
        { id: 't2', cwd: project, title: 'b', overrides: {}, accountId: 'gone' }
      ])
    )
    const h = make()
    await h.controller.restore()
    await h.controller.whenSettled()
    const [t1, t2] = h.controller.list()
    expect(t1!.accountId).toBe('work')
    expect(t2!.accountId).toBeUndefined()
    expect(h.starts[0]!.configDir).toBe(DIRS['work'])
  })

  test('смена учётки: транскрипт копируется, тот же разговор продолжается под новой', async () => {
    const h = make()
    const tab = h.controller.create(project)
    await h.controller.whenSettled()
    h.manager.get(tab.id)!.send({ text: 'привет', attachments: [] })
    await h.controller.whenSettled()
    await vi.waitFor(() => expect(h.controller.list()[0]!.lastSessionId).toBe('sess-1'))

    const outcome = await h.controller.switchAccount(tab.id, 'work')
    expect(outcome).toBe('resumed')
    expect(h.copies).toEqual([['sess-1', project, MAIN_ACCOUNT_ID, 'work']])
    const last = h.starts.at(-1)!
    expect(last.configDir).toBe(DIRS['work'])
    expect(last.resume).toBe('sess-1')
    expect(h.controller.list()[0]!.accountId).toBe('work')
    expect(stored()[0]!['accountId']).toBe('work')
    expect(h.notices()).toContain('Чат переведён на учётку «Работа».')
    // The person's own act: a limit being waited out is theirs again.
    expect(h.personActed).toHaveBeenCalledTimes(1)
    expect(h.sessionUps.at(-1)).toEqual({ carried: 0 })

    // And back to «Основная»: no variable, no field.
    expect(await h.controller.switchAccount(tab.id, MAIN_ACCOUNT_ID)).toBe('resumed')
    expect(h.starts.at(-1)!.configDir).toBeUndefined()
    expect(stored()[0]).not.toHaveProperty('accountId')
  })

  test('транскрипт не перенёсся — новый разговор под новой учёткой, сказано честно', async () => {
    const h = make({ copyOk: false })
    const tab = h.controller.create(project)
    await h.controller.whenSettled()
    h.manager.get(tab.id)!.send({ text: 'привет', attachments: [] })
    await vi.waitFor(() => expect(h.controller.list()[0]!.lastSessionId).toBe('sess-1'))

    expect(await h.controller.switchAccount(tab.id, 'home', { auto: true })).toBe('fresh')
    expect(h.starts.at(-1)!.resume).toBeUndefined()
    expect(h.notices()).toContain(
      'Разговор продолжится с начала под учёткой «Дом»: прошлую переписку перенести не удалось.'
    )
    // A fresh conversation: the core carries nothing on there.
    expect(h.sessionUps.at(-1)).toEqual({ carried: 0, clean: true })
    // Qclod's own move is no act of the person's.
    expect(h.personActed).not.toHaveBeenCalled()
  })

  test('та же учётка, неизвестная учётка, серверный чат — не переключает', async () => {
    const h = make()
    const tab = h.controller.create(project)
    await h.controller.whenSettled()
    expect(await h.controller.switchAccount(tab.id, MAIN_ACCOUNT_ID)).toBe(false)
    expect(await h.controller.switchAccount(tab.id, 'nope')).toBe(false)
    expect(h.copies).toEqual([])
  })

  test('прошлый разговор из истории открывается под «Основной»', async () => {
    const h = make({ defaultId: 'work' })
    const tab = h.controller.openSession(project, 'old-1')
    expect(tab.accountId).toBeUndefined()
  })
})
