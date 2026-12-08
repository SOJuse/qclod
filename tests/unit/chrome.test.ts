import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createFakeSdk } from '../fixtures/fake-sdk/index.mjs'
import { AgentSession } from '../../src/main/agent/AgentSession'
import type { AgentDriver, DriverOptions } from '../../src/main/agent/driver'
import {
  chromeLaunch,
  chromeStatus,
  cliKnowsChrome,
  forgetChromeSupport,
  helpKnowsChrome
} from '../../src/main/agent/chromeSupport'
import { DEFAULT_SETTINGS, SETTINGS_FILE, loadSettings } from '../../src/main/store/settingsStore'
import { sanitizeSettingsFields } from '../../src/main/tabs/sanitize'
import { SidePanel, chromeView } from '../../src/renderer/components/SidePanel'
import { AgentSection } from '../../src/renderer/components/settings/AgentSection'
import { EMPTY_PANEL } from '../../src/renderer/state/useAppStore'
import { REMOTE_OFF } from '../../src/shared/remote'
import type { ChromeInfo, PanelData } from '../../src/shared/types'

/**
 * «Связь с Chrome» (phone-chrome). Under the SDK the CLI does not connect
 * Claude in Chrome by itself, whatever its «Enabled by default» says (live
 * check, CLI 2.1.317: no claude-in-chrome server without --chrome, and its
 * /chrome state answers `at_startup: true` — the host's job). Qclod passes
 * --chrome to a local chat when the CLI knows it.
 */

/** `claude --help` of CLI 2.1.317, the lines around the flag. */
const HELP_2_1_317 = [
  '  --brief                               Enable SendUserMessage tool for',
  '                                        agent-to-user communication',
  '  --chrome                              Enable Claude in Chrome integration',
  '  --cloud [description|session_id|url]  Create a cloud session with the given',
  '  --no-chrome                           Disable Claude in Chrome integration'
].join('\n')

/** The /chrome state a live CLI 2.1.317 gave (getChromeDialog) with --chrome. */
const DIALOG_LIVE = {
  allowed: true,
  subscriber: true,
  wsl: false,
  installed: true,
  connected: true,
  enabled_by_default: true,
  at_startup: false,
  urls: { install: 'https://claude.ai/chrome', reconnect: 'https://clau.de/chrome/reconnect', permissions: 'https://clau.de/chrome/permissions' }
}

afterEach(() => forgetChromeSupport())

describe('знает ли CLI --chrome', () => {
  test('по справке: есть строка флага — да; только --no-chrome или нет вовсе — нет', () => {
    expect(helpKnowsChrome(HELP_2_1_317)).toBe(true)
    expect(helpKnowsChrome('  --no-chrome   Disable')).toBe(false)
    expect(helpKnowsChrome('Usage: claude [options]\n  --verbose')).toBe(false)
  })

  test('спрашивается один раз на файл; отказ CLI — «не знает», и в следующий раз спросят снова', async () => {
    const run = vi.fn(async () => HELP_2_1_317)
    expect(await cliKnowsChrome('C:/нет/такого/claude.exe', run)).toBe(true)
    expect(await cliKnowsChrome('C:/нет/такого/claude.exe', run)).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('C:/нет/такого/claude.exe', ['--help'])

    const broken = vi.fn(async () => {
      throw new Error('ENOENT')
    })
    expect(await cliKnowsChrome('C:/другой/claude.exe', broken)).toBe(false)
    expect(await cliKnowsChrome('C:/другой/claude.exe', broken)).toBe(false)
    expect(broken).toHaveBeenCalledTimes(2)
  })

  test('cli.js старого npm-пакета спрашивается через node; пустой путь — не спрашивается', async () => {
    const run = vi.fn(async () => 'Usage')
    expect(await cliKnowsChrome('C:/npm/cli.js', run)).toBe(false)
    expect(run).toHaveBeenCalledWith('node', ['C:/npm/cli.js', '--help'])
    expect(await cliKnowsChrome('', run)).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('как запускается связь', () => {
  const yes = async (): Promise<boolean> => true
  const no = async (): Promise<boolean> => false

  test('включено и CLI умеет — --chrome к флагам пользователя', async () => {
    expect(await chromeLaunch(true, { verbose: null }, yes)).toEqual({ launch: 'on', args: { verbose: null, chrome: null } })
  })

  test('выключено — ничего не добавляется и CLI не спрашивают', async () => {
    const knows = vi.fn(yes)
    expect(await chromeLaunch(false, {}, knows)).toEqual({ launch: 'off', args: {} })
    expect(knows).not.toHaveBeenCalled()
  })

  test('CLI не знает флага — не добавляется (старый CLI не стартовал бы)', async () => {
    expect(await chromeLaunch(true, {}, no)).toEqual({ launch: 'unsupported', args: {} })
    expect(await chromeLaunch(true, {}, async () => Promise.reject(new Error('x')))).toEqual({ launch: 'unsupported', args: {} })
  })

  test('свой --chrome или --no-chrome в «Дополнительных флагах» сильнее настройки', async () => {
    expect(await chromeLaunch(false, { chrome: null }, no)).toEqual({ launch: 'on', args: { chrome: null } })
    expect(await chromeLaunch(true, { 'no-chrome': null }, yes)).toEqual({ launch: 'off', args: { 'no-chrome': null } })
  })

  test('состояние /chrome CLI → панель', () => {
    expect(chromeStatus(DIALOG_LIVE)).toEqual({ installed: true, connected: true })
    expect(chromeStatus({ ...DIALOG_LIVE, installed: false, connected: false })).toEqual({ installed: false, connected: false })
    expect(chromeStatus({ ...DIALOG_LIVE, allowed: false })).toMatchObject({ blocked: 'policy' })
    expect(chromeStatus({ ...DIALOG_LIVE, subscriber: false })).toMatchObject({ blocked: 'subscription' })
    expect(chromeStatus(null)).toBeNull()
  })
})

describe('AgentSession: --chrome', () => {
  function start(opts: {
    enabled?: boolean
    knows?: boolean
    extraFlags?: string
    server?: boolean
    dialog?: Record<string, unknown>
  }): Promise<{ seen: DriverOptions; panels: Array<Partial<PanelData>>; session: AgentSession }> {
    let seen: DriverOptions | null = null
    const panels: Array<Partial<PanelData>> = []
    const session = new AgentSession({
      tabId: 't1',
      cwd: 'C:/проект',
      overrides: opts.extraFlags ? { extraFlags: opts.extraFlags } : {},
      agentPath: 'claude',
      resolveAgent: () => 'C:/bin/claude.exe',
      askPermission: async () => ({ behavior: 'allow' as const }),
      chrome: { enabled: () => opts.enabled ?? true, knows: async () => opts.knows ?? true },
      ...(opts.server ? { server: { hostId: 'h1' } as never } : {}),
      createDriver: (options) => {
        seen = options
        return createFakeSdk({
          steps: [],
          ...(opts.dialog ? { chromeDialog: opts.dialog } : {}),
          init: { mcpServers: [{ name: 'claude-in-chrome', status: 'connected' }] }
        } as never) as unknown as AgentDriver
      }
    })
    session.onPanel((patch) => panels.push(patch))
    return session.start().then(async () => {
      await session.refreshMcp()
      return { seen: seen!, panels, session }
    })
  }

  const lastChrome = (panels: Array<Partial<PanelData>>): ChromeInfo | undefined =>
    panels.filter((p) => p.chrome).at(-1)?.chrome

  test('локальный чат: --chrome уходит агенту, панель знает и спрашивает CLI о расширении', async () => {
    const { seen, panels, session } = await start({ dialog: DIALOG_LIVE })
    expect(seen.extraArgs).toEqual({ chrome: null })
    expect(lastChrome(panels)).toEqual({ launch: 'on', installed: true, connected: true })
    await session.dispose()
  })

  test('настройка выключена — флага нет, панель: «выключена»', async () => {
    const { seen, panels, session } = await start({ enabled: false })
    expect(seen.extraArgs).toEqual({})
    expect(lastChrome(panels)).toEqual({ launch: 'off' })
    await session.dispose()
  })

  test('флаги пользователя остаются, его --no-chrome сильнее', async () => {
    const a = await start({ extraFlags: '--verbose' })
    expect(a.seen.extraArgs).toEqual({ verbose: null, chrome: null })
    await a.session.dispose()
    const b = await start({ extraFlags: '--no-chrome' })
    expect(b.seen.extraArgs).toEqual({ 'no-chrome': null })
    expect(lastChrome(b.panels)).toEqual({ launch: 'off' })
    await b.session.dispose()
  })

  test('CLI без --chrome — не передаётся, панель: «не умеет»', async () => {
    const { seen, panels, session } = await start({ knows: false })
    expect(seen.extraArgs).toEqual({})
    expect(lastChrome(panels)).toEqual({ launch: 'unsupported' })
    await session.dispose()
  })

  test('серверный чат — никакого --chrome: браузер на этой машине, не на сервере', async () => {
    const { seen, panels, session } = await start({ server: true })
    expect(seen.extraArgs).toEqual({})
    expect(lastChrome(panels)).toBeUndefined()
    await session.dispose()
  })
})

describe('панель: строка Chrome', () => {
  const chrome = (patch: Partial<ChromeInfo> = {}): ChromeInfo => ({ launch: 'on', ...patch })
  const server = [{ name: 'claude-in-chrome', status: 'connected' as const }]

  test.each([
    ['выключена', { launch: 'off' }, server, 'disabled', 'выключена в настройках'],
    ['старый CLI', { launch: 'unsupported' }, [], 'disabled', 'эта версия Claude Code не умеет'],
    ['запрещено', { blocked: 'policy' }, server, 'failed', 'запрещена организацией'],
    ['без подписки', { blocked: 'subscription' }, [], 'failed', 'нужна подписка claude.ai'],
    ['нет расширения', { installed: false }, server, 'needs-auth', 'расширение не найдено'],
    ['подключено', { installed: true, connected: true }, server, 'connected', 'включена'],
    ['сервер упал', {}, [{ name: 'claude-in-chrome', status: 'failed' as const }], 'failed', 'упал'],
    ['CLI не поднял сервер', {}, [{ name: 'github', status: 'connected' as const }], 'failed', 'Claude Code не включил'],
    ['ещё не известно', {}, [], 'pending', 'ждёт']
  ] as const)('%s', (_name, patch, mcp, status, text) => {
    expect(chromeView(chrome(patch as Partial<ChromeInfo>), [...mcp])).toMatchObject({ status, text })
  })

  test('в разделе MCP — строка Chrome; без связи (серверный чат) её нет', () => {
    const render = (patch: Partial<PanelData>): string =>
      renderToStaticMarkup(
        createElement(SidePanel, {
          data: { ...EMPTY_PANEL, ...patch },
          started: true,
          remote: REMOTE_OFF,
          onRemote: () => undefined,
          mode: 'docked',
          active: true,
          onClose: () => undefined
        })
      )
    const html = render({ chrome: chrome({ installed: true }), mcp: server })
    expect(html).toMatch(/data-testid="panel-chrome" data-state="connected"/)
    expect(html).toContain('Chrome')
    expect(render({})).not.toContain('panel-chrome')
  })
})

describe('настройка «Связь с Chrome»', () => {
  test('по умолчанию включена; выключенная сохраняется; не-boolean отбрасывается', () => {
    expect(DEFAULT_SETTINGS.chrome).toBe(true)
    const dir = mkdtempSync(join(tmpdir(), 'qclod-chrome-'))
    try {
      expect(loadSettings(dir).chrome).toBe(true)
      writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify({ chrome: false }), 'utf8')
      expect(loadSettings(dir).chrome).toBe(false)
      writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify({ chrome: 'yes' }), 'utf8')
      expect(loadSettings(dir).chrome).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    expect(sanitizeSettingsFields({ chrome: false })).toEqual({ chrome: false })
  })

  test('в разделе «Запуск агента» — переключатель', () => {
    const html = renderToStaticMarkup(
      createElement(AgentSection, {
        settings: { ...DEFAULT_SETTINGS, defaults: { ...DEFAULT_SETTINGS.defaults } },
        patch: async () => DEFAULT_SETTINGS,
        models: [],
        version: '1.0.0'
      } as never)
    )
    expect(html).toContain('data-testid="setting-chrome"')
    expect(html).toContain('Связь с Chrome')
    expect(html).toMatch(/data-testid="setting-chrome"[^>]*checked|checked[^>]*data-testid="setting-chrome"/)
  })
})
