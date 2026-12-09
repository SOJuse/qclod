import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { copyConversation, createProfile, isAccountId, mainConfigFile, profileDir, profileEnv } from '../../src/main/accounts/profiles'
import { exhausted, nextAccount, type Candidate } from '../../src/main/accounts/pickNext'
import { ACCOUNTS_FILE, loadAccounts, sanitizeAccountName, sanitizeAccountsFile } from '../../src/main/accounts/accountStore'
import { AccountService, type AccountServiceDeps } from '../../src/main/accounts/AccountService'
import { parseAccountStatus } from '../../src/main/accounts/accountStatus'
import { accountsHandlers } from '../../src/main/accounts/accountsIpc'
import { loadTabs, saveTabs } from '../../src/main/store/tabsStore'
import { createDriverFactory } from '../../src/main/agent/createDriver'
import { MAIN_ACCOUNT_ID, MAIN_ACCOUNT_NAME } from '../../src/shared/accounts'
import type { TabState } from '../../src/shared/types'

vi.mock('../../src/main/agent/sdkDriver', () => ({ createSdkDriver: vi.fn() }))

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qclod-accounts-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  delete process.env['QCLOD_FAKE_SDK']
})

describe('профиль: папка и окружение', () => {
  test('«Основная» — без папки; другая — userData/accounts/<id>; путь вместо id не пройдёт', () => {
    expect(profileDir('C:/ud', MAIN_ACCOUNT_ID)).toBeNull()
    expect(profileDir('C:/ud', undefined)).toBeNull()
    expect(profileDir('C:/ud', 'acc-1')).toBe(join('C:/ud', 'accounts', 'acc-1'))
    expect(profileDir('C:/ud', '../evil')).toBeNull()
    expect(isAccountId('a/b')).toBe(false)
    expect(isAccountId('acc-12ab')).toBe(true)
  })

  test('окружение: CLAUDE_CONFIG_DIR поверх базы; без профиля — база как есть', () => {
    const base = { PATH: 'p', CLAUDE_CONFIG_DIR: 'C:/mine' }
    expect(profileEnv(base, null)).toBe(base)
    expect(profileEnv(undefined, null)).toBeUndefined()
    expect(profileEnv(base, 'C:/ud/accounts/a')).toEqual({ PATH: 'p', CLAUDE_CONFIG_DIR: 'C:/ud/accounts/a' })
  })

  test('.claude.json основного профиля — в CLAUDE_CONFIG_DIR, иначе в домашней папке', () => {
    expect(mainConfigFile({ CLAUDE_CONFIG_DIR: 'C:/c' }, 'C:/home')).toBe(join('C:/c', '.claude.json'))
    expect(mainConfigFile({}, 'C:/home')).toBe(join('C:/home', '.claude.json'))
  })

  test('процесс чата получает CLAUDE_CONFIG_DIR профиля, и VPN поверх', async () => {
    process.env['QCLOD_FAKE_SDK'] = resolve(__dirname, '../fixtures/fake-sdk/index.mjs')
    const g = globalThis as { __qclodAgentStarts?: Array<{ configDir: string | null }>; __qclodAgentProxy?: string | null }
    g.__qclodAgentStarts = []
    const opts = { cwd: 'C:/p', executablePath: 'claude', canUseTool: async () => ({ behavior: 'allow' as const }) }

    const plain = await createDriverFactory()({ ...opts, configDir: 'C:/ud/accounts/a' })
    await plain.dispose()
    expect(g.__qclodAgentStarts.at(-1)!.configDir).toBe('C:/ud/accounts/a')

    const viaVpn = createDriverFactory({ localProxyEnv: async () => ({ HTTPS_PROXY: 'http://127.0.0.1:1' }) })
    await (await viaVpn({ ...opts, configDir: 'C:/ud/accounts/b' })).dispose()
    expect(g.__qclodAgentStarts.at(-1)!.configDir).toBe('C:/ud/accounts/b')
    expect(g.__qclodAgentProxy).toBe('http://127.0.0.1:1')

    await (await createDriverFactory()(opts)).dispose()
    expect(g.__qclodAgentStarts.at(-1)!.configDir).toBeNull()
  })
})

describe('перенос разговора между профилями', () => {
  const cwd = 'C:\\work\\app'
  const folder = 'C--work-app'

  test('транскрипт и папка сабагентов копируются в ту же папку проекта; источник не меняется', () => {
    const from = join(dir, 'main')
    const to = join(dir, 'other')
    const src = join(from, 'projects', folder)
    mkdirSync(join(src, 's1', 'subagents'), { recursive: true })
    writeFileSync(join(src, 's1.jsonl'), '{"a":1}\n')
    writeFileSync(join(src, 's1', 'subagents', 'agent-x.jsonl'), '{"b":2}\n')

    const result = copyConversation('s1', cwd, from, to)
    expect(result.ok).toBe(true)
    expect(readFileSync(join(to, 'projects', folder, 's1.jsonl'), 'utf8')).toBe('{"a":1}\n')
    expect(readFileSync(join(to, 'projects', folder, 's1', 'subagents', 'agent-x.jsonl'), 'utf8')).toBe('{"b":2}\n')
    expect(readFileSync(join(src, 's1.jsonl'), 'utf8')).toBe('{"a":1}\n')
  })

  test('уже лежащая копия заменяется — источник новее', () => {
    const from = join(dir, 'main')
    const to = join(dir, 'other')
    mkdirSync(join(from, 'projects', folder), { recursive: true })
    mkdirSync(join(to, 'projects', folder), { recursive: true })
    writeFileSync(join(from, 'projects', folder, 's1.jsonl'), 'new\n')
    writeFileSync(join(to, 'projects', folder, 's1.jsonl'), 'old\n')
    expect(copyConversation('s1', cwd, from, to).ok).toBe(true)
    expect(readFileSync(join(to, 'projects', folder, 's1.jsonl'), 'utf8')).toBe('new\n')
  })

  test('нет файла — не перенеслось; id-путь не пройдёт', () => {
    expect(copyConversation('nope', cwd, join(dir, 'a'), join(dir, 'b'))).toEqual({ ok: false, reason: 'файл разговора не найден' })
    expect(copyConversation('../x', cwd, join(dir, 'a'), join(dir, 'b')).ok).toBe(false)
  })
})

describe('новый профиль', () => {
  test('«Взять мои настройки и MCP»: копии settings.json, CLAUDE.md и mcpServers; исходники целы', () => {
    const main = join(dir, 'main')
    mkdirSync(main)
    writeFileSync(join(main, 'settings.json'), '{"model":"opus"}')
    writeFileSync(join(main, 'CLAUDE.md'), '# мои правила')
    const config = join(dir, '.claude.json')
    const configText = JSON.stringify({ oauthAccount: { secret: 1 }, mcpServers: { git: { command: 'git-mcp' } } })
    writeFileSync(config, configText)

    const profile = join(dir, 'accounts', 'a')
    createProfile(profile, { mainDir: main, mainConfigFile: config })
    expect(readFileSync(join(profile, 'settings.json'), 'utf8')).toBe('{"model":"opus"}')
    expect(readFileSync(join(profile, 'CLAUDE.md'), 'utf8')).toBe('# мои правила')
    // Only the MCP servers: never the main account's login.
    expect(JSON.parse(readFileSync(join(profile, '.claude.json'), 'utf8'))).toEqual({ mcpServers: { git: { command: 'git-mcp' } } })
    expect(readFileSync(config, 'utf8')).toBe(configText)
  })

  test('без галочки — пустая папка', () => {
    const profile = join(dir, 'accounts', 'b')
    createProfile(profile, null)
    expect(existsSync(profile)).toBe(true)
    expect(existsSync(join(profile, 'settings.json'))).toBe(false)
  })
})

describe('следующая учётка при лимите', () => {
  const now = 1_000_000
  const list: Candidate[] = [
    { id: 'main', loggedIn: true },
    { id: 'a', loggedIn: false },
    { id: 'b', loggedIn: true, limitedUntil: now + 1000 },
    { id: 'c', loggedIn: true },
    { id: 'd', loggedIn: null }
  ]

  test('по порядку после текущей: пропускает невошедшие, неизвестные и с исчерпанным лимитом', () => {
    expect(nextAccount(list, 'main', now)).toBe('c')
    expect(nextAccount(list, 'c', now)).toBe('main')
  })

  test('время сброса прошло — учётка снова годится', () => {
    expect(nextAccount(list, 'main', now + 2000)).toBe('b')
  })

  test('полное окно лимитов (100 %, не сброшено) — тоже исчерпана', () => {
    const full: Candidate = { id: 'x', loggedIn: true, limits: { fiveHour: { utilization: 1, resetsAt: now / 1000 + 60 }, sevenDay: null } }
    expect(exhausted(full, now)).toBe(true)
    expect(exhausted(full, now + 61_000)).toBe(false)
  })

  test('некуда — null (ждать сброса)', () => {
    expect(nextAccount([{ id: 'main', loggedIn: true }], 'main', now)).toBeNull()
    expect(nextAccount([{ id: 'main', loggedIn: true }, { id: 'a', loggedIn: false }], 'main', now)).toBeNull()
  })
})

describe('accounts.json', () => {
  test('«Основная» всегда есть и первая по умолчанию; мусор отброшен', () => {
    const f = sanitizeAccountsFile({
      accounts: [{ id: 'a', name: '  Работа\n ' }, { id: 'a', name: 'дубль' }, { id: '../x', name: 'путь' }, 7],
      defaultId: 'zzz',
      switchOnLimit: 'yes',
      limitedUntil: { a: 5, ghost: 9, main: 'x' }
    })
    expect(f.accounts).toEqual([
      { id: MAIN_ACCOUNT_ID, name: MAIN_ACCOUNT_NAME },
      { id: 'a', name: 'Работа' }
    ])
    expect(f.defaultId).toBe(MAIN_ACCOUNT_ID)
    expect(f.switchOnLimit).toBe(false)
    expect(f.limitedUntil).toEqual({ a: 5 })
  })

  test('имя: одна строка, не пустое, не длиннее 40', () => {
    expect(sanitizeAccountName('   ')).toBeNull()
    expect(sanitizeAccountName('a'.repeat(60))).toHaveLength(40)
  })

  test('нет файла — одна «Основная»', () => {
    expect(loadAccounts(dir).accounts).toEqual([{ id: MAIN_ACCOUNT_ID, name: MAIN_ACCOUNT_NAME }])
  })
})

describe('claude auth status --json', () => {
  test('вошли: почта и план; не вошли; не JSON', () => {
    expect(parseAccountStatus('{"loggedIn":true,"email":"me@x.io","subscriptionType":"max","orgId":"o"}')).toEqual({
      loggedIn: true,
      email: 'me@x.io',
      plan: 'max'
    })
    expect(parseAccountStatus('{"loggedIn":false,"authMethod":"none"}')).toEqual({ loggedIn: false })
    expect(parseAccountStatus('oops')).toEqual({ loggedIn: null })
  })
})

function service(over: Partial<AccountServiceDeps> = {}) {
  const changes: unknown[] = []
  const envs: NodeJS.ProcessEnv[] = []
  let ids = 0
  const s = new AccountService({
    userData: dir,
    mainDir: () => join(dir, 'main'),
    mainConfigFile: () => join(dir, '.claude.json'),
    readStatus: async (env) => {
      envs.push(env)
      return env['CLAUDE_CONFIG_DIR']?.includes('accounts') ? { loggedIn: true, email: 'b@x' } : { loggedIn: true, email: 'a@x' }
    },
    logout: async () => undefined,
    startLogin: () => ({ sendCode: () => undefined, cancel: () => undefined }),
    onChanged: (v) => changes.push(v),
    onLoginProgress: () => undefined,
    newId: () => `acc-${++ids}`,
    baseEnv: () => ({ PATH: 'p' }),
    now: () => 1000,
    ...over
  })
  return { s, changes, envs }
}

describe('AccountService', () => {
  test('добавить, порядок, по умолчанию, удалить — всё в accounts.json', () => {
    const { s } = service()
    const a = s.add('Работа', false)
    expect(a).toMatchObject({ id: 'acc-1', name: 'Работа', main: false, loggedIn: false })
    expect(s.configDir('acc-1')).toBe(join(dir, 'accounts', 'acc-1'))
    expect(existsSync(join(dir, 'accounts', 'acc-1'))).toBe(true)
    s.add('Дом', false)
    s.move('acc-2', -1)
    expect(s.view().accounts.map((x) => x.id)).toEqual([MAIN_ACCOUNT_ID, 'acc-2', 'acc-1'])
    s.setOptions({ defaultId: 'acc-1', switchOnLimit: true })
    const onDisk = JSON.parse(readFileSync(join(dir, ACCOUNTS_FILE), 'utf8'))
    expect(onDisk.defaultId).toBe('acc-1')
    expect(onDisk.switchOnLimit).toBe(true)

    s.remove('acc-1')
    expect(s.has('acc-1')).toBe(false)
    expect(s.defaultId).toBe(MAIN_ACCOUNT_ID)
    expect(existsSync(join(dir, 'accounts', 'acc-1'))).toBe(false)
    // «Основная» stays.
    s.remove(MAIN_ACCOUNT_ID)
    expect(s.has(MAIN_ACCOUNT_ID)).toBe(true)
  })

  test('без имени — отказ', () => {
    expect(() => service().s.add('  ', true)).toThrow('Назовите учётку')
  })

  test('статус спрашивается под профилем учётки', async () => {
    const { s, envs } = service()
    s.add('Работа', false)
    await s.refresh()
    expect(envs.map((e) => e['CLAUDE_CONFIG_DIR'])).toEqual([undefined, join(dir, 'accounts', 'acc-1')])
    expect(s.view().accounts.map((a) => a.email)).toEqual(['a@x', 'b@x'])
  })

  test('лимит учётки запоминается до сброса и переживает перезапуск; следующая — с учётом его', async () => {
    const { s } = service()
    s.add('Работа', false)
    await s.refresh()
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBe('acc-1')
    s.markLimited('acc-1', 5000)
    expect(s.nextFor(MAIN_ACCOUNT_ID)).toBeNull()
    expect(s.view().accounts[1]!.limitedUntil).toBe(5000)
    // Read again from disk, after the reset.
    const later = service({ now: () => 6000 }).s
    expect(later.view().accounts[1]!.limitedUntil).toBeUndefined()
  })

  test('вход: по «готово» статус спрашивается снова', async () => {
    let progress: ((p: { state: 'done' }) => void) | null = null
    const { s } = service({
      startLogin: (_env, onProgress) => {
        progress = onProgress
        return { sendCode: () => onProgress({ state: 'done' }), cancel: () => undefined }
      }
    })
    s.add('Работа', false)
    expect(s.view().accounts[1]!.loggedIn).toBe(false)
    s.login('acc-1')
    s.loginCode('acc-1', 'code')
    expect(progress).not.toBeNull()
    await vi.waitFor(() => expect(s.view().accounts[1]!.loggedIn).toBe(true))
  })
})

describe('IPC учёток', () => {
  test('удаление переводит её чаты на «Основную», потом удаляет; чужое не пройдёт', async () => {
    const { s } = service()
    s.add('Работа', false)
    const tabs = [{ id: 't1', accountId: 'acc-1' }, { id: 't2' }] as TabState[]
    const switched: Array<[string, string]> = []
    const h = accountsHandlers({
      accounts: s,
      tabs: () => tabs,
      switchTab: async (id, acc) => {
        switched.push([id, acc])
        return 'resumed'
      },
      newChat: () => null
    })
    expect(await h.setTab('t2', 'nope')).toBe(false)
    expect(await h.setTab('t2', '../x')).toBe(false)
    const view = await h.remove('acc-1')
    expect(switched).toEqual([['t1', MAIN_ACCOUNT_ID]])
    expect(view.accounts.map((a) => a.id)).toEqual([MAIN_ACCOUNT_ID])
  })
})

describe('tabs.json', () => {
  test('учётка чата сохраняется; «Основная» и серверный чат — без поля', () => {
    const base = { title: 't', overrides: {} }
    saveTabs(dir, [
      { ...base, id: '1', cwd: dir, accountId: 'acc-1' },
      { ...base, id: '2', cwd: dir, accountId: MAIN_ACCOUNT_ID },
      { ...base, id: '3', cwd: '/srv', accountId: 'acc-1', server: { hostId: 'h' } },
      { ...base, id: '4', cwd: dir, accountId: '../x' }
    ])
    const loaded = loadTabs(dir)
    expect(loaded.map((t) => t.accountId)).toEqual(['acc-1', undefined, undefined, undefined])
  })
})

describe('hotfix 1.0.5: a new profile never takes the owner\'s login', () => {
  test('profileSettings drops apiKeyHelper and the login variables, keeps the rest', async () => {
    const { profileSettings } = await import('../../src/main/accounts/profiles')
    const out = profileSettings(
      JSON.stringify({
        model: 'opus',
        apiKeyHelper: 'echo sk',
        env: { ANTHROPIC_API_KEY: 'sk', CLAUDE_CONFIG_DIR: '/x', FOO: '1' }
      })
    )
    expect(JSON.parse(out!)).toEqual({ model: 'opus', env: { FOO: '1' } })
    expect(profileSettings('{"model":"opus"}')).toBe('{"model":"opus"}')
    expect(profileSettings('not json')).toBeNull()
  })

  test('the main profile runs without CLAUDE_CONFIG_DIR; a profile without a secure-storage override', async () => {
    const { profileEnv } = await import('../../src/main/accounts/profiles')
    const base = { PATH: '/bin', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/elsewhere' }
    expect(profileEnv(base, null)).toBe(base)
    expect(profileEnv(base, '/u/accounts/a')).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/u/accounts/a' })
  })
})
