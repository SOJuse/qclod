// 1.1.0: which web links open in Qclod's «Просмотр» and which in the browser.
import { describe, expect, test, vi } from 'vitest'
import {
  DEFAULT_LINK_OPEN_MODE,
  isClaudeHost,
  isClaudeUrl,
  isLinkOpenMode,
  isLinkPlace,
  LINK_OPEN_LABEL,
  LINK_OPEN_MODES,
  linkPlace,
  normalizeAddress,
  webUrl
} from '@shared/webLinks'
import { makeLinkOpener } from '@main/browser/links'
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '@main/store/settingsStore'
import { mergeDefaults, sanitizeSettingsFields } from '@main/tabs/sanitize'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('хосты Claude', () => {
  test('сами имена и любые поддомены', () => {
    for (const host of [
      'claude.ai',
      'www.claude.ai',
      'a.b.claude.ai',
      'claude.site',
      'x.claude.site',
      'claude.com',
      'code.claude.com',
      'anthropic.com',
      'console.anthropic.com',
      'abc123.claudeusercontent.com',
      'CLAUDE.AI',
      'claude.ai.'
    ]) {
      expect(isClaudeHost(host), host).toBe(true)
    }
  })

  test('похожие имена — не Claude', () => {
    for (const host of [
      '',
      'example.com',
      'notclaude.ai',
      'claude.ai.evil.com',
      'evilclaude.com',
      'claude.aii',
      'anthropic.com.ru',
      'fakeanthropic.com',
      // Only subdomains serve artifact content.
      'claudeusercontent.com',
      'xclaudeusercontent.com',
      'ai',
      'com'
    ]) {
      expect(isClaudeHost(host), host).toBe(false)
    }
  })

  test('адрес целиком: только http(s) и по хосту, а не по тексту', () => {
    expect(isClaudeUrl('https://claude.ai/public/artifacts/abc')).toBe(true)
    expect(isClaudeUrl('http://claude.site/x')).toBe(true)
    expect(isClaudeUrl('https://evil.com/?next=https://claude.ai/')).toBe(false)
    expect(isClaudeUrl('https://claude.ai@evil.com/')).toBe(false)
    expect(isClaudeUrl('https://evil.com/claude.ai')).toBe(false)
    expect(isClaudeUrl('file:///claude.ai/x')).toBe(false)
    expect(isClaudeUrl('javascript:alert("claude.ai")')).toBe(false)
    expect(isClaudeUrl(42)).toBe(false)
  })

  test('webUrl: http и https с хостом, остальное — null', () => {
    expect(webUrl('https://example.com/a?b#c')?.hostname).toBe('example.com')
    for (const bad of ['', 'not a url', 'file:///C:/x', 'ms-msdt:/id', 'javascript:1', 'tg://socks', 'https://', null, {}, 'https://a.com/' + 'x'.repeat(9000)]) {
      expect(webUrl(bad), String(bad).slice(0, 30)).toBeNull()
    }
  })
})

describe('куда идёт ссылка', () => {
  const claude = 'https://claude.ai/public/artifacts/1'
  const other = 'https://example.com/x'

  test('по умолчанию: Claude — в Qclod, остальное — в браузере', () => {
    expect(DEFAULT_LINK_OPEN_MODE).toBe('claude')
    expect(linkPlace(claude, 'claude')).toBe('inside')
    expect(linkPlace(other, 'claude')).toBe('browser')
  })

  test('«все в Qclod» и «все в браузере»', () => {
    expect(linkPlace(claude, 'all')).toBe('inside')
    expect(linkPlace(other, 'all')).toBe('inside')
    expect(linkPlace(claude, 'browser')).toBe('browser')
    expect(linkPlace(other, 'browser')).toBe('browser')
  })

  test('выбор для одной ссылки сильнее настройки', () => {
    expect(linkPlace(other, 'browser', 'inside')).toBe('inside')
    expect(linkPlace(claude, 'all', 'browser')).toBe('browser')
  })

  test('страница входа — всегда в браузере, пока её не открыли в Qclod сами', () => {
    const login = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x'
    expect(linkPlace(login, 'claude')).toBe('browser')
    expect(linkPlace(login, 'all')).toBe('browser')
    expect(linkPlace(login, 'all', 'inside')).toBe('inside')
  })

  test('не веб-адрес не идёт никуда, даже по своему выбору', () => {
    for (const bad of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-msdt:/id', '', 'claude.ai', 7, null]) {
      expect(linkPlace(bad, 'all')).toBeNull()
      expect(linkPlace(bad, 'all', 'inside')).toBeNull()
      expect(linkPlace(bad, 'browser', 'browser')).toBeNull()
    }
  })

  test('значения настройки и места — только известные', () => {
    expect(LINK_OPEN_MODES).toEqual(['claude', 'all', 'browser'])
    for (const m of LINK_OPEN_MODES) {
      expect(isLinkOpenMode(m)).toBe(true)
      expect(LINK_OPEN_LABEL[m]).not.toBe('')
    }
    for (const bad of ['', 'ALL', 'inside', 1, null, undefined, ['all']]) expect(isLinkOpenMode(bad)).toBe(false)
    expect(isLinkPlace('inside')).toBe(true)
    expect(isLinkPlace('browser')).toBe(true)
    for (const bad of ['all', '', 1, null]) expect(isLinkPlace(bad)).toBe(false)
  })
})

describe('открытие ссылки из main', () => {
  function opener(mode: 'claude' | 'all' | 'browser') {
    const inside = vi.fn((_url: string): void => undefined)
    const browser = vi.fn(async (_url: string): Promise<void> => undefined)
    const open = makeLinkOpener({ mode: () => mode, inside, browser })
    return { open, inside, browser }
  }

  test('настройка читается на каждой ссылке и решает место', async () => {
    let mode: 'claude' | 'all' | 'browser' = 'claude'
    const inside = vi.fn((_url: string): void => undefined)
    const browser = vi.fn(async (_url: string): Promise<void> => undefined)
    const open = makeLinkOpener({ mode: () => mode, inside, browser })
    expect(await open('https://claude.ai/x')).toBe('inside')
    expect(await open('https://example.com/x')).toBe('browser')
    mode = 'all'
    expect(await open('https://example.com/x')).toBe('inside')
    mode = 'browser'
    expect(await open('https://claude.ai/x')).toBe('browser')
    expect(inside.mock.calls.map((c) => c[0])).toEqual(['https://claude.ai/x', 'https://example.com/x'])
    expect(browser.mock.calls.map((c) => c[0])).toEqual(['https://example.com/x', 'https://claude.ai/x'])
  })

  test('свой выбор: «в Qclod» и «в браузере» мимо настройки', async () => {
    const a = opener('browser')
    expect(await a.open('https://example.com/', 'inside')).toBe('inside')
    expect(a.inside).toHaveBeenCalledWith('https://example.com/')
    expect(a.browser).not.toHaveBeenCalled()
    const b = opener('all')
    expect(await b.open('https://claude.ai/', 'browser')).toBe('browser')
    expect(b.browser).toHaveBeenCalledWith('https://claude.ai/')
    expect(b.inside).not.toHaveBeenCalled()
  })

  test('не веб-адрес не открывается нигде', async () => {
    const { open, inside, browser } = opener('all')
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ms-msdt:/id', 5, null, undefined]) {
      expect(await open(bad)).toBeNull()
      expect(await open(bad, 'browser')).toBeNull()
    }
    expect(inside).not.toHaveBeenCalled()
    expect(browser).not.toHaveBeenCalled()
  })
})

describe('адресная строка «Просмотра»', () => {
  test('http(s) как есть, имя сайта — с https, локальный адрес — с http', () => {
    expect(normalizeAddress('https://claude.ai/new')).toBe('https://claude.ai/new')
    expect(normalizeAddress('  http://example.com  ')).toBe('http://example.com/')
    expect(normalizeAddress('claude.ai/new')).toBe('https://claude.ai/new')
    expect(normalizeAddress('example.com:8080/x')).toBe('https://example.com:8080/x')
    expect(normalizeAddress('localhost:5173')).toBe('http://localhost:5173/')
    expect(normalizeAddress('127.0.0.1:3000/a')).toBe('http://127.0.0.1:3000/a')
  })

  test('другие схемы и просто слова не принимаются', () => {
    for (const bad of ['', '   ', 'file:///C:/x', 'javascript:alert(1)', 'about:blank', 'chrome://settings', 'mailto:a@b.c', 'data:text/html,x', 'привет', 'два слова.com', 'https://']) {
      expect(normalizeAddress(bad), bad).toBeNull()
    }
  })
})

describe('настройка «Открывать ссылки»', () => {
  test('по умолчанию — Claude в Qclod; принимаются только три значения', () => {
    expect(DEFAULT_SETTINGS.openLinks).toBe('claude')
    for (const m of LINK_OPEN_MODES) expect(sanitizeSettingsFields({ openLinks: m })).toEqual({ openLinks: m })
    for (const bad of ['inside', 'ALL', '', 1, true, null, ['all'], { mode: 'all' }]) {
      expect(sanitizeSettingsFields({ openLinks: bad }), String(bad)).toEqual({})
    }
  })

  test('плохое значение из окна не меняет настройку, хорошее — меняет', () => {
    const base = { ...DEFAULT_SETTINGS, defaults: { ...DEFAULT_SETTINGS.defaults }, voice: { ...DEFAULT_SETTINGS.voice } }
    expect(mergeDefaults(base, { openLinks: 'evil' } as never).openLinks).toBe('claude')
    expect(mergeDefaults(base, { openLinks: 'all' }).openLinks).toBe('all')
  })

  test('settings.json: значение переживает сохранение, чужое читается как умолчание', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qclod-links-'))
    try {
      saveSettings(dir, { ...DEFAULT_SETTINGS, openLinks: 'browser' })
      expect(loadSettings(dir).openLinks).toBe('browser')
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ openLinks: 'everywhere' }), 'utf8')
      expect(loadSettings(dir).openLinks).toBe('claude')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
