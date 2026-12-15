import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeSdk, type FakeStep } from '../fixtures/fake-sdk/index.mjs'
import { AutonomyHost } from '../../src/main/autonomy/autonomyHost'
import { TabController } from '../../src/main/tabs/TabController'
import { AgentSessionManager } from '../../src/main/agent/AgentSessionManager'
import type { AgentDriver } from '../../src/main/agent/driver'
import { LayoutStore } from '../../src/main/store/layoutStore'
import { AccountService, BROKEN_FOR_MS } from '../../src/main/accounts/AccountService'
import { createLimitSwitch } from '../../src/main/accounts/limitSwitch'
import { nextAccount } from '../../src/main/accounts/pickNext'
import { SWITCH_PROBE_TEXTS } from '../../src/core/autonomy/texts'
import { MAIN_ACCOUNT_ID } from '../../src/shared/accounts'
import type { RibbonEvent } from '../../src/shared/types'

// Учётки: an account that does not take the work after the move at a limit —
// the chat goes on to the next one, or back to wait out the first limit.

let store = ''
let project = ''
let userData = ''
beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'qclod-ls-'))
  project = mkdtempSync(join(tmpdir(), 'qclod-lsp-'))
  userData = mkdtempSync(join(tmpdir(), 'qclod-lsu-'))
})
afterEach(() => {
  for (const dir of [store, project, userData]) rmSync(dir, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, what: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`не дождались: ${what}`)
    await sleep(10)
  }
}

type Who = 'main' | 'b' | 'c'
const LIMIT: FakeStep[] = [{ kind: 'limitHit', resetsInMs: 600_000 }]
const OK: FakeStep[] = [{ kind: 'text', text: 'сделано' }]

/**
 * «Основная» and the accounts «Б» (acc-1) and «В» (acc-2, when asked for).
 * `turns` — what each account's agent does with a message; `loggedIn` — what
 * `claude auth status` says of each when asked now (the list was read while all were in).
 */
async function rig(opts: { third?: boolean; turns: Partial<Record<Who, FakeStep[]>>; loggedOut?: Who[] }) {
  const made: Array<{ who: Who; resume: string | undefined; fake: ReturnType<typeof createFakeSdk> }> = []
  const ribbon: RibbonEvent[] = []
  const log: string[] = []
  const loggedOut = new Set<Who>()
  let ids = 0
  const whoOf = (configDir: string | undefined | null): Who =>
    !configDir ? 'main' : configDir.endsWith('acc-1') ? 'b' : 'c'
  const accounts = new AccountService({
    userData,
    mainDir: () => join(userData, 'main'),
    mainConfigFile: () => join(userData, '.claude.json'),
    readStatus: async (env) => ({ loggedIn: !loggedOut.has(whoOf(env['CLAUDE_CONFIG_DIR'])) }),
    logout: async () => undefined,
    startLogin: (_env, onProgress) => ({ sendCode: () => onProgress({ state: 'done' }), cancel: () => undefined }),
    onChanged: () => undefined,
    onLoginProgress: () => undefined,
    newId: () => `acc-${++ids}`,
    baseEnv: () => ({ PATH: 'p' })
  })
  accounts.add('Б', false)
  if (opts.third) accounts.add('В', false)
  accounts.setOptions({ switchOnLimit: true })
  await accounts.refresh()
  // From here on the list is stale for these.
  for (const who of opts.loggedOut ?? []) loggedOut.add(who)

  const manager = new AgentSessionManager({
    getAgentPath: () => 'claude',
    resolveAgent: () => 'C:/bin/claude.exe',
    askPermission: async () => ({ behavior: 'deny' as const }),
    createDriver: (o) => {
      const who = whoOf(o.configDir)
      const fake = createFakeSdk({ sessionId: 'S1', steps: [], nextTurn: opts.turns[who] ?? OK })
      made.push({ who, resume: o.resume, fake })
      return fake as unknown as AgentDriver
    }
  })
  const controller: TabController = new TabController({
    manager,
    accounts: {
      has: (id) => accounts.has(id),
      defaultId: () => MAIN_ACCOUNT_ID,
      configDir: (id) => accounts.configDir(id),
      copyConversation: () => true,
      name: (id) => accounts.nameOf(id)
    },
    autonomy: {
      tabAdded: (id, record) => host.tabAdded(id, record),
      tabClosed: (id) => host.tabClosed(id),
      sessionAdopted: (id, session) => host.sessionAdopted(id, session),
      sessionUp: (id, session, carried, clean) => host.sessionUp(id, session, carried, clean),
      personActed: (id) => host.personActed(id),
      switchDied: (id, error) => host.switchDied(id, error)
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
  const host: AutonomyHost = new AutonomyHost({
    controller: {
      list: () => controller.list(),
      revive: (id) => controller.revive(id),
      notice: (id, text, tone) => controller.notice(id, text, tone),
      setAutonomyRecord: (id, record) => controller.setAutonomyRecord(id, record)
    },
    manager,
    autoAnswerMs: () => 5000,
    alert: () => undefined,
    onAwakeChange: () => undefined,
    random: () => 0,
    accounts: createLimitSwitch({
      accounts,
      tabs: {
        accountOf: (id) => controller.accountOf(id),
        switchAccount: (id, to, o) => controller.switchAccount(id, to, o),
        notice: (id, text, tone) => controller.notice(id, text, tone)
      },
      log: (line) => log.push(line)
    })
  })
  const notices = (): string[] =>
    ribbon.flatMap((e) => e.changes.flatMap((c) => (c.kind === 'append' && c.item.kind === 'notice' ? [c.item.text] : [])))
  const continued = (i: number): boolean => made[i]?.fake.sent.some((s) => s.text === 'продолжай') === true
  const problemOf = (id: string): string | undefined => accounts.view().accounts.find((a) => a.id === id)?.problem

  await controller.restore()
  await controller.whenSettled()
  const id = controller.list()[0]!.id
  controller.send(id, { text: 'работай', attachments: [] })
  return { controller, manager, accounts, host, made, notices, continued, problemOf, log, id }
}

describe('учётка не ответила после переключения при лимите', () => {
  test('ход под новой учёткой кончился ошибкой — следующая учётка, «продолжай» уходит снова', async () => {
    const r = await rig({ third: true, turns: { main: LIMIT, b: [{ kind: 'turnError' }] } })
    await until(() => r.made.length === 3 && r.continued(2), '«продолжай» под третьей учёткой')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'b', 'c'])
    expect(r.continued(1)).toBe(true)
    expect(r.made[2]!.resume).toBe('S1')
    expect(r.controller.list()[0]!.accountId).toBe('acc-2')
    const reason = SWITCH_PROBE_TEXTS.turnError('authentication_failed')
    expect(r.notices()).toContain(`Учётка «Б» не ответила после переключения: ${reason}. Пробую следующую.`)
    expect(r.problemOf('acc-1')).toBe(reason)
    // The third account's turn went through: nothing is held against it.
    await until(() => r.log.some((l) => l.includes('acc-2 ответила')), 'проба третьей учётки прошла')
    expect(r.problemOf('acc-2')).toBeUndefined()
    // Nothing of the conversation in the log.
    expect(r.log.join('\n')).not.toMatch(/работай|продолжай|сделано/)
    expect(r.log.some((l) => l.includes('лимит учётки main') && l.includes('решение: переключаться'))).toBe(true)
  })

  test('других учёток нет — чат возвращается на первую и ждёт сброса; «продолжай» туда не идёт', async () => {
    const r = await rig({ turns: { main: LIMIT, b: [{ kind: 'turnError', error: 'server_error' }] } })
    await until(() => r.made.length === 3, 'чат снова под первой учёткой')
    await until(() => r.notices().some((t) => t.startsWith('Лимит подписки исчерпан')), 'ожидание сброса')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'b', 'main'])
    expect(r.controller.list()[0]!.accountId).toBeUndefined()
    expect(r.notices()).toContain('Учётка «Б» не ответила после переключения: ошибка «server_error».')
    expect(r.notices()).toContain('Других учёток нет — жду сброса лимита «Основная».')
    await sleep(150)
    expect(r.continued(2)).toBe(false)
    expect(r.made).toHaveLength(3)
    expect(r.host.viewOf(r.id).limitWait).not.toBeNull()
    expect(r.problemOf('acc-1')).toBe('ошибка «server_error»')
  })

  test('процесс новой учётки умер, не представившись: «не вошёл» — без «Войти», дальше на следующую', async () => {
    const r = await rig({
      third: true,
      turns: { main: LIMIT, b: [{ kind: 'crash', message: 'Not logged in · Please run /login', beforeInit: true }] }
    })
    await until(() => r.made.length === 3 && r.continued(2), '«продолжай» под третьей учёткой')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'b', 'c'])
    expect(r.notices()).toContain(
      `Учётка «Б» не ответила после переключения: ${SWITCH_PROBE_TEXTS.notLoggedIn}. Пробую следующую.`
    )
    await until(() => r.manager.get(r.id)?.status === 'idle', 'ход под третьей учёткой закончен')
    expect(r.controller.list()[0]!.accountId).toBe('acc-2')
  })

  test('умер по другой причине — не чистый разговор, а следующая учётка с тем же разговором', async () => {
    const r = await rig({
      third: true,
      turns: { main: LIMIT, b: [{ kind: 'crash', message: 'spawn EPERM.', beforeInit: true }] }
    })
    await until(() => r.made.length === 3 && r.continued(2), '«продолжай» под третьей учёткой')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'b', 'c'])
    expect(r.made[2]!.resume).toBe('S1')
    expect(r.notices()).toContain('Учётка «Б» не ответила после переключения: spawn EPERM. Пробую следующую.')
    expect(r.notices().some((t) => t.startsWith('Сессия не запустилась'))).toBe(false)
  })

  test('умер, а других учёток нет — назад на первую, ждёт сброса', async () => {
    const r = await rig({
      turns: { main: LIMIT, b: [{ kind: 'crash', message: 'Not logged in · Please run /login', beforeInit: true }] }
    })
    await until(() => r.made.length === 3, 'чат снова под первой учёткой')
    await until(() => r.host.viewOf(r.id).limitWait !== null, 'ожидание сброса')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'b', 'main'])
    await sleep(100)
    expect(r.continued(2)).toBe(false)
  })

  test('список устарел: учётка на деле вышла — проверка перед переключением её пропускает', async () => {
    const r = await rig({ third: true, turns: { main: LIMIT }, loggedOut: ['b'] })
    await until(() => r.made.length === 2 && r.continued(1), '«продолжай» под третьей учёткой')
    expect(r.made.map((m) => m.who)).toEqual(['main', 'c'])
    expect(r.notices()).toContain('Лимит учётки «Основная» — переключились на «В».')
    expect(r.accounts.view().accounts[1]!.loggedIn).toBe(false)
    expect(r.log.some((l) => l.includes('кандидат acc-1') && l.includes('не вошёл'))).toBe(true)
  })

  test('устарел, и больше некуда — ждёт сброса там, где был', async () => {
    const r = await rig({ turns: { main: LIMIT }, loggedOut: ['b'] })
    await until(() => r.notices().some((t) => t.startsWith('Лимит подписки исчерпан')), 'ожидание сброса')
    expect(r.made).toHaveLength(1)
  })
})

describe('AccountService: учётка, которая не ответила', () => {
  function service(now: () => number = () => 1000) {
    let ids = 0
    let done: (() => void) | null = null
    const s = new AccountService({
      userData,
      mainDir: () => join(userData, 'main'),
      mainConfigFile: () => join(userData, '.claude.json'),
      readStatus: async () => ({ loggedIn: true }),
      logout: async () => undefined,
      startLogin: (_env, onProgress) => {
        done = () => onProgress({ state: 'done' })
        return { sendCode: () => undefined, cancel: () => undefined }
      },
      onChanged: () => undefined,
      onLoginProgress: () => undefined,
      newId: () => `acc-${++ids}`,
      baseEnv: () => ({ PATH: 'p' }),
      now
    })
    return { s, loginDone: () => done?.() }
  }

  test('nextAccount пропускает сломанную', () => {
    const list = [
      { id: 'a', loggedIn: true },
      { id: 'b', loggedIn: true, broken: true },
      { id: 'c', loggedIn: true }
    ]
    expect(nextAccount(list, 'a', 0)).toBe('c')
    expect(nextAccount(list.slice(0, 2), 'a', 0)).toBeNull()
  })

  test('markBroken: видна в списке причиной и не выбирается; clearBroken — снова в деле', async () => {
    const { s } = service()
    s.add('Б', false)
    await s.refresh()
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBe('acc-1')
    s.markBroken('acc-1', 'нет входа')
    expect(s.view().accounts[1]!.problem).toBe('нет входа')
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBeNull()
    s.clearBroken('acc-1')
    expect(s.view().accounts[1]!.problem).toBeUndefined()
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBe('acc-1')
  })

  test('вход под учёткой снимает пометку; со временем она снимается сама', async () => {
    let now = 1000
    const { s, loginDone } = service(() => now)
    s.add('Б', false)
    await s.refresh()
    s.markBroken('acc-1', 'нет входа')
    s.login('acc-1')
    loginDone()
    await vi.waitFor(() => expect(s.view().accounts[1]!.problem).toBeUndefined())

    s.markBroken('acc-1', 'нет ответа')
    now += BROKEN_FOR_MS - 1
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBeNull()
    now += 1
    expect(s.view().accounts[1]!.problem).toBeUndefined()
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBe('acc-1')
  })
})

describe('limitSwitch: человек вмешался, проба прошла', () => {
  function fake() {
    const calls: string[] = []
    let at = MAIN_ACCOUNT_ID
    const broken = new Map<string, string>()
    const limited = new Set<string>()
    const order = [MAIN_ACCOUNT_ID, 'b']
    const sw = createLimitSwitch({
      accounts: {
        switchOnLimit: true,
        nextFor: (from) => order.find((id) => id !== from && !broken.has(id) && !limited.has(id)) ?? null,
        markLimited: (id) => void limited.add(id),
        markBroken: (id, reason) => void broken.set(id, reason),
        clearBroken: (id) => void broken.delete(id),
        refresh: async () => undefined,
        nameOf: (id) => id ?? MAIN_ACCOUNT_ID,
        has: () => true,
        view: () => ({
          accounts: order.map((id) => ({ id, name: id, main: id === MAIN_ACCOUNT_ID, loggedIn: true })),
          defaultId: MAIN_ACCOUNT_ID,
          switchOnLimit: true
        })
      },
      tabs: {
        accountOf: () => at,
        switchAccount: async (_id, to) => {
          calls.push(`switch:${to}`)
          at = to
          return 'resumed'
        },
        notice: (_id, text) => void calls.push(text)
      },
      log: () => undefined
    })
    return { sw, calls, broken, at: () => at }
  }

  test('пока проверяли кандидата, человек взял чат — переключения нет', async () => {
    const f = fake()
    expect(await f.sw.switchAtLimit('t', () => false)).toBe(false)
    expect(f.calls).toEqual([])
  })

  test('проба прошла — пометка с учётки снята', async () => {
    const f = fake()
    await f.sw.switchAtLimit('t')
    f.broken.set('b', 'было')
    f.sw.switchSettled('t')
    expect(f.broken.has('b')).toBe(false)
  })

  test('провал без других учёток: сначала wait(), потом переезд назад', async () => {
    const f = fake()
    expect(f.sw.canSwitch('t', { resetsAt: null, weekly: false })).toBe(true)
    await f.sw.switchAtLimit('t')
    f.calls.length = 0
    await f.sw.switchFailed('t', 'причина', () => void f.calls.push('wait'))
    expect(f.calls).toEqual([
      'Учётка «b» не ответила после переключения: причина.',
      'wait',
      'Других учёток нет — жду сброса лимита «main».',
      'switch:main'
    ])
    expect(f.at()).toBe(MAIN_ACCOUNT_ID)
  })
})
