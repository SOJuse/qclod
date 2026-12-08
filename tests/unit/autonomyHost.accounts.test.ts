import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeSdk } from '../fixtures/fake-sdk/index.mjs'
import { AutonomyHost } from '../../src/main/autonomy/autonomyHost'
import { TabController } from '../../src/main/tabs/TabController'
import { AgentSessionManager } from '../../src/main/agent/AgentSessionManager'
import type { AgentDriver } from '../../src/main/agent/driver'
import { LayoutStore } from '../../src/main/store/layoutStore'
import { ACCOUNT_TEXTS, MAIN_ACCOUNT_ID } from '../../src/shared/accounts'
import type { RibbonEvent } from '../../src/shared/types'

// Учётки: a limit with «переключаться при лимите» — the chat moves on and carries on.

let store = ''
let project = ''
beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'qclod-hacc-'))
  project = mkdtempSync(join(tmpdir(), 'qclod-haccp-'))
})
afterEach(() => {
  for (const dir of [store, project]) rmSync(dir, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`не дождались: ${what}`)
    await sleep(10)
  }
}

function rig(opts: { canMove: boolean }) {
  const made: Array<{ configDir: string | undefined; resume: string | undefined; fake: ReturnType<typeof createFakeSdk> }> = []
  const ribbon: RibbonEvent[] = []
  const limited: Array<[string, number | null]> = []
  const manager = new AgentSessionManager({
    getAgentPath: () => 'claude',
    resolveAgent: () => 'C:/bin/claude.exe',
    askPermission: async () => ({ behavior: 'deny' as const }),
    createDriver: (o) => {
      // The main profile runs into the limit; «Работа» goes through.
      const fake = createFakeSdk({
        sessionId: 'S1',
        configDir: o.configDir ?? null,
        steps: [],
        nextTurn: [{ kind: 'limitHit', resetsInMs: 600_000, mainOnly: true }, { kind: 'text', text: 'сделано' }]
      })
      made.push({ configDir: o.configDir, resume: o.resume, fake })
      return fake as unknown as AgentDriver
    }
  })
  const controller: TabController = new TabController({
    manager,
    accounts: {
      has: (id) => id === MAIN_ACCOUNT_ID || id === 'work',
      defaultId: () => MAIN_ACCOUNT_ID,
      configDir: (id) => (id === 'work' ? 'C:/profiles/work' : null),
      copyConversation: () => true,
      name: (id) => (id === 'work' ? 'Работа' : 'Основная')
    },
    autonomy: {
      tabAdded: (id, record) => host.tabAdded(id, record),
      tabClosed: (id) => host.tabClosed(id),
      sessionAdopted: (id, session) => host.sessionAdopted(id, session),
      sessionUp: (id, session, carried, clean) => host.sessionUp(id, session, carried, clean),
      personActed: (id) => host.personActed(id)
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
    accounts: {
      canSwitch: (id, limit) => {
        limited.push([controller.accountOf(id), limit.resetsAt])
        return opts.canMove
      },
      switchAtLimit: async (id) => {
        controller.notice(id, ACCOUNT_TEXTS.limitSwitched('Основная', 'Работа'), 'info')
        return (await controller.switchAccount(id, 'work', { auto: true })) !== false
      }
    }
  })
  const notices = (): string[] =>
    ribbon.flatMap((e) => e.changes.flatMap((c) => (c.kind === 'append' && c.item.kind === 'notice' ? [c.item.text] : [])))
  return { controller, manager, made, notices, limited }
}

describe('AutonomyHost: лимит и учётки', () => {
  test('лимит основной учётки — чат на «Работе», тот же разговор, «продолжай»', async () => {
    const r = rig({ canMove: true })
    await r.controller.restore()
    await r.controller.whenSettled()
    const id = r.controller.list()[0]!.id
    r.controller.send(id, { text: 'работай', attachments: [] })

    await until(() => r.made.length === 2, 'сессия под другой учёткой')
    await until(() => r.made[1]!.fake.sent.some((s) => s.text === 'продолжай'), '«продолжай» под новой учёткой')
    expect(r.made[1]!.configDir).toBe('C:/profiles/work')
    expect(r.made[1]!.resume).toBe('S1')
    expect(r.controller.list()[0]!.accountId).toBe('work')
    expect(r.limited[0]![0]).toBe(MAIN_ACCOUNT_ID)
    expect(r.limited[0]![1]).toBeGreaterThan(Date.now())
    expect(r.notices()).toContain('Лимит учётки «Основная» — переключились на «Работа».')
    expect(r.notices().some((t) => t.startsWith('Лимит подписки исчерпан'))).toBe(false)
  })

  test('переключаться некуда — ждёт сброса, как раньше', async () => {
    const r = rig({ canMove: false })
    await r.controller.restore()
    await r.controller.whenSettled()
    const id = r.controller.list()[0]!.id
    r.controller.send(id, { text: 'работай', attachments: [] })
    await until(() => r.notices().some((t) => t.startsWith('Лимит подписки исчерпан')), 'ожидание сброса')
    expect(r.made).toHaveLength(1)
  })
})
