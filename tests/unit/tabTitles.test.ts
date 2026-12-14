import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createFakeSdk } from '../fixtures/fake-sdk/index.mjs'
import { TabController, type TabAccounts } from '../../src/main/tabs/TabController'
import { AgentSessionManager } from '../../src/main/agent/AgentSessionManager'
import type { AgentDriver } from '../../src/main/agent/driver'
import { TABS_FILE } from '../../src/main/store/tabsStore'
import { LayoutStore } from '../../src/main/store/layoutStore'
import { MAIN_ACCOUNT_ID } from '../../src/shared/accounts'
import type { TabState } from '../../src/shared/types'

// 1.1.0: a chat's title — the person's own or taken from the first message — and its place among the chats.

let store = ''
let projectA = ''
let projectB = ''

beforeEach(() => {
  store = mkdtempSync(join(tmpdir(), 'qclod-titles-'))
  projectA = mkdtempSync(join(tmpdir(), 'qclod-ta-'))
  projectB = mkdtempSync(join(tmpdir(), 'qclod-tb-'))
})
afterEach(() => {
  for (const dir of [store, projectA, projectB]) rmSync(dir, { recursive: true, force: true })
})

const PROFILE = 'C:/profiles/work'

function make(opts: { renameFails?: number; noRename?: boolean } = {}) {
  /** Every title written into a conversation's record: (sessionId, title, cwd, configDir). */
  const renames: Array<[string, string, string, string | undefined]> = []
  const changed: TabState[][] = []
  let failures = opts.renameFails ?? 0
  let sessions = 0
  const accounts: TabAccounts = {
    has: (id) => id === MAIN_ACCOUNT_ID || id === 'work',
    defaultId: () => MAIN_ACCOUNT_ID,
    configDir: (id) => (id === 'work' ? PROFILE : null),
    copyConversation: () => true,
    name: () => 'Основная'
  }
  const manager = new AgentSessionManager({
    getAgentPath: () => 'claude',
    resolveAgent: () => 'C:/bin/claude.exe',
    askPermission: async () => ({ behavior: 'deny' as const }),
    createDriver: () => {
      sessions += 1
      return createFakeSdk({ steps: [], sessionId: `sess-${sessions}` }) as unknown as AgentDriver
    }
  })
  const controller = new TabController({
    manager,
    accounts,
    storeDir: store,
    layout: new LayoutStore(store, () => undefined),
    defaultCwd: projectA,
    getDefaults: () => ({}),
    history: { list: async () => [], transcript: async () => [] },
    ...(opts.noRename
      ? {}
      : {
          renameSession: async (sessionId: string, title: string, cwd: string, configDir?: string) => {
            renames.push([sessionId, title, cwd, configDir])
            if (failures > 0) {
              failures -= 1
              throw new Error('записи ещё нет')
            }
          }
        }),
    onChanged: (tabs) => changed.push(tabs),
    onRibbon: () => undefined,
    onPanel: () => undefined,
    onStatus: () => undefined,
    onCommands: () => undefined
  })
  /** The person writes in the chat, and the turn ends. */
  const say = async (id: string, text: string): Promise<boolean> => {
    await controller.whenSettled()
    const taken = controller.send(id, { text, attachments: [] })
    await controller.whenSettled()
    return taken
  }
  const titleOf = (id: string): string => controller.list().find((t) => t.id === id)!.title
  const tabOf = (id: string): TabState => controller.list().find((t) => t.id === id)!
  return { controller, manager, renames, changed, say, titleOf, tabOf }
}

const stored = (): Array<Record<string, unknown>> => JSON.parse(readFileSync(join(store, TABS_FILE), 'utf8'))

describe('TabController: автоматическое название', () => {
  test('новый чат зовётся папкой, пока человек не написал; первое сообщение даёт название', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    expect(tab.title).toBe(basename(projectA))

    await h.say(tab.id, '  почини   сборку на Windows  \nвторая строка')
    expect(h.titleOf(tab.id)).toBe('почини сборку на Windows')
    expect(stored()[0]!['title']).toBe('почини сборку на Windows')
    expect(stored()[0]).not.toHaveProperty('titleCustom')

    // Only the first one names the chat.
    await h.say(tab.id, 'а теперь тесты')
    expect(h.titleOf(tab.id)).toBe('почини сборку на Windows')
    // An automatic title is the conversation's own first words: nothing is written into its record.
    expect(h.renames).toEqual([])
  })

  test('длинное сообщение — 48 знаков с многоточием', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.say(tab.id, 'я'.repeat(300))
    expect(h.titleOf(tab.id)).toBe(`${'я'.repeat(47)}…`)
  })

  test('слэш-команда и пустой текст не считаются; называет следующее сообщение', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.say(tab.id, '/compact')
    await h.say(tab.id, '   ')
    expect(h.titleOf(tab.id)).toBe(basename(projectA))
    await h.say(tab.id, 'первое настоящее')
    expect(h.titleOf(tab.id)).toBe('первое настоящее')
  })

  test('«продолжай» от Qclod идёт мимо send контроллера и чат не называет', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.controller.whenSettled()
    h.manager.get(tab.id)!.send({ text: 'продолжай', attachments: [] }, { auto: true })
    await h.controller.whenSettled()
    expect(h.titleOf(tab.id)).toBe(basename(projectA))
  })

  test('чат, открытый из истории, держит название разговора', async () => {
    const h = make()
    const tab = h.controller.openSession(projectA, 'old-session', 'Давний разговор')
    await h.say(tab.id, 'продолжим')
    expect(h.titleOf(tab.id)).toBe('Давний разговор')
  })

  test('сообщение, которое никуда не ушло, чат не называет', async () => {
    const h = make()
    expect(h.controller.send('нет-такого', { text: 'привет', attachments: [] })).toBe(false)
    expect(h.changed.flat().some((t) => t.title === 'привет')).toBe(false)
  })

  test('«Начать заново»: автоматическое название снова папка, своё остаётся', async () => {
    const h = make()
    const auto = h.controller.create(projectA)
    const own = h.controller.create(projectB)
    await h.say(auto.id, 'первый разговор')
    h.controller.rename(own.id, 'Моё')
    await h.controller.restart(auto.id)
    await h.controller.restart(own.id)
    expect(h.titleOf(auto.id)).toBe(basename(projectA))
    expect(h.titleOf(own.id)).toBe('Моё')
    // The new conversation names itself again.
    await h.say(auto.id, 'второй разговор')
    expect(h.titleOf(auto.id)).toBe('второй разговор')
  })
})

describe('TabController: «Переименовать»', () => {
  test('своё название: одной строкой, в tabs.json с пометкой, сообщение его не меняет', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    const renamed = h.controller.rename(tab.id, '  Релиз \n 1.1.0  ')
    expect(renamed?.title).toBe('Релиз 1.1.0')
    expect(renamed?.titleCustom).toBe(true)
    expect(stored()[0]).toMatchObject({ title: 'Релиз 1.1.0', titleCustom: true })
    expect(h.changed.at(-1)![0]!.title).toBe('Релиз 1.1.0')

    await h.say(tab.id, 'первое сообщение')
    expect(h.titleOf(tab.id)).toBe('Релиз 1.1.0')
  })

  test('своё название переживает перезапуск приложения', async () => {
    const first = make()
    const tab = first.controller.create(projectA)
    first.controller.rename(tab.id, 'Моё')
    await first.controller.whenSettled()

    const second = make()
    await second.controller.restore()
    expect(second.tabOf(tab.id)).toMatchObject({ title: 'Моё', titleCustom: true })
    await second.say(tab.id, 'привет')
    expect(second.titleOf(tab.id)).toBe('Моё')
  })

  test('переименован до того, как у сессии появился id — название пишется, как только она представилась', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.controller.whenSettled()
    expect(h.controller.sessionIdOf(tab.id)).toBeNull()

    h.controller.rename(tab.id, 'Рано назвали')
    await h.controller.whenSettled()
    expect(h.renames).toEqual([])

    await h.say(tab.id, 'привет')
    expect(h.renames).toEqual([['sess-1', 'Рано назвали', projectA, undefined]])
    // Written once: the next turn owes nothing.
    await h.say(tab.id, 'ещё')
    expect(h.renames).toHaveLength(1)
  })

  test('у сессии есть id — название пишется в запись разговора сразу', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.say(tab.id, 'привет')
    h.controller.rename(tab.id, 'Теперь так')
    await h.controller.whenSettled()
    expect(h.renames).toEqual([['sess-1', 'Теперь так', projectA, undefined]])
  })

  test('чат учётки — запись в папке её профиля', async () => {
    const h = make()
    const tab = h.controller.create(projectA, {}, undefined, undefined, undefined, 'work')
    await h.say(tab.id, 'привет')
    h.controller.rename(tab.id, 'Рабочий')
    await h.controller.whenSettled()
    expect(h.renames).toEqual([['sess-1', 'Рабочий', projectA, PROFILE]])
  })

  test('записи ещё нет — название дописывается, когда ход закончился', async () => {
    const h = make({ renameFails: 1 })
    const tab = h.controller.create(projectA)
    h.controller.rename(tab.id, 'Назвали')
    await h.say(tab.id, 'привет')
    // Refused when the session introduced itself, written when the turn ended.
    expect(h.renames).toEqual([
      ['sess-1', 'Назвали', projectA, undefined],
      ['sess-1', 'Назвали', projectA, undefined]
    ])
    await h.say(tab.id, 'ещё')
    expect(h.renames).toHaveLength(2)
  })

  test('пустое название возвращает автоматическое — и в записи разговора тоже', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.say(tab.id, 'почини сборку')
    h.controller.rename(tab.id, 'Своё')
    const back = h.controller.rename(tab.id, '   ')
    await h.controller.whenSettled()
    expect(back?.title).toBe('почини сборку')
    expect(back?.titleCustom).toBeUndefined()
    expect(stored()[0]).not.toHaveProperty('titleCustom')
    expect(h.renames.at(-1)).toEqual(['sess-1', 'почини сборку', projectA, undefined])
  })

  test('пустое название у чата без своего — ничего не меняет и никуда не пишет', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    await h.say(tab.id, 'почини сборку')
    const before = h.changed.length
    expect(h.controller.rename(tab.id, '')?.title).toBe('почини сборку')
    await h.controller.whenSettled()
    expect(h.changed).toHaveLength(before)
    expect(h.renames).toEqual([])
  })

  test('своё название, взятое назад после перезапуска приложения, — папка, и следующее сообщение называет чат', async () => {
    const first = make()
    const tab = first.controller.create(projectA)
    first.controller.rename(tab.id, 'Моё')
    await first.controller.whenSettled()

    const second = make()
    await second.controller.restore()
    expect(second.controller.rename(tab.id, '')?.title).toBe(basename(projectA))
    await second.say(tab.id, 'новое дело')
    expect(second.titleOf(tab.id)).toBe('новое дело')
  })

  test('tabs:update с названием — то же «Переименовать»; чужого чата нет', async () => {
    const h = make()
    const tab = h.controller.create(projectA)
    const updated = h.controller.update(tab.id, { title: 'Через окно' })
    expect(updated).toMatchObject({ title: 'Через окно', titleCustom: true })
    expect(h.controller.update('нет-такого', { title: 'x' })).toBeUndefined()
    expect(h.controller.rename('нет-такого', 'x')).toBeUndefined()
    // Overrides still go the old way, with the title untouched.
    expect(h.controller.update(tab.id, { overrides: { model: 'opus' } })).toMatchObject({
      title: 'Через окно',
      overrides: { model: 'opus' }
    })
  })

  test('без способа писать в запись название живёт во вкладке', async () => {
    const h = make({ noRename: true })
    const tab = h.controller.create(projectA)
    await h.say(tab.id, 'привет')
    expect(h.controller.rename(tab.id, 'Только здесь')?.title).toBe('Только здесь')
    expect(stored()[0]).toMatchObject({ title: 'Только здесь', titleCustom: true })
  })

  test('серверный чат: название только во вкладке, в запись ничего не пишется', async () => {
    const h = make()
    writeFileSync(
      join(store, TABS_FILE),
      JSON.stringify([{ id: 'srv', cwd: '/home/u/p', title: 'p', lastSessionId: 'remote-1', server: { hostId: 'h1' } }]),
      'utf8'
    )
    await h.controller.restore().catch(() => undefined)
    expect(h.controller.rename('srv', 'На сервере')).toMatchObject({ title: 'На сервере', titleCustom: true })
    await h.controller.whenSettled()
    expect(h.renames).toEqual([])
    expect(stored()[0]).toMatchObject({ title: 'На сервере', titleCustom: true, server: { hostId: 'h1' } })
  })
})

describe('TabController.move', () => {
  const ids = (h: ReturnType<typeof make>): string[] => h.controller.list().map((t) => t.id)

  test('чат встаёт перед другим чатом своего проекта; порядок сохраняется и сообщается', async () => {
    const h = make()
    const a = h.controller.create(projectA)
    const b = h.controller.create(projectB)
    const c = h.controller.create(projectA)
    const d = h.controller.create(projectA)
    const before = h.changed.length

    expect(h.controller.move(d.id, a.id)).toBe(true)
    expect(ids(h)).toEqual([d.id, a.id, b.id, c.id])
    expect(stored().map((t) => t['id'])).toEqual([d.id, a.id, b.id, c.id])
    expect(h.changed).toHaveLength(before + 1)
    expect(h.changed.at(-1)!.map((t) => t.id)).toEqual([d.id, a.id, b.id, c.id])

    // The order survives a restart.
    await h.controller.whenSettled()
    const again = make()
    await again.controller.restore()
    expect(ids(again)).toEqual([d.id, a.id, b.id, c.id])
  })

  test('null — последним среди чатов своего проекта, чужие проекты не трогает', () => {
    const h = make()
    const a = h.controller.create(projectA)
    const b = h.controller.create(projectB)
    const c = h.controller.create(projectA)
    const b2 = h.controller.create(projectB)

    expect(h.controller.move(a.id, null)).toBe(true)
    // After c, the last chat of its own project — not after b2.
    expect(ids(h)).toEqual([b.id, c.id, a.id, b2.id])
  })

  test('в чужой проект чат не переходит', () => {
    const h = make()
    const a = h.controller.create(projectA)
    const b = h.controller.create(projectB)
    const before = h.changed.length
    expect(h.controller.move(a.id, b.id)).toBe(false)
    expect(ids(h)).toEqual([a.id, b.id])
    expect(h.changed).toHaveLength(before)
  })

  test('на своё место, перед собой, перед несуществующим, несуществующий — false', () => {
    const h = make()
    const a = h.controller.create(projectA)
    const c = h.controller.create(projectA)
    const before = h.changed.length
    expect(h.controller.move(a.id, a.id)).toBe(false)
    expect(h.controller.move(a.id, c.id)).toBe(false)
    expect(h.controller.move(c.id, null)).toBe(false)
    expect(h.controller.move(a.id, 'нет-такого')).toBe(false)
    expect(h.controller.move('нет-такого', a.id)).toBe(false)
    expect(ids(h)).toEqual([a.id, c.id])
    expect(h.changed).toHaveLength(before)
  })

  test('единственный чат проекта остаётся на месте', () => {
    const h = make()
    const a = h.controller.create(projectA)
    const b = h.controller.create(projectB)
    expect(h.controller.move(a.id, null)).toBe(false)
    expect(ids(h)).toEqual([a.id, b.id])
  })

  test('активный чат и сессии переезд не трогает', async () => {
    const h = make()
    const a = h.controller.create(projectA)
    const c = h.controller.create(projectA)
    await h.controller.whenSettled()
    const session = h.manager.get(a.id)
    expect(h.controller.move(c.id, a.id)).toBe(true)
    expect(h.controller.activeTabId).toBe(c.id)
    expect(h.manager.get(a.id)).toBe(session)
  })
})
