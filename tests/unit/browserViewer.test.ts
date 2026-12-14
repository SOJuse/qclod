// 1.1.0: «Просмотр» — the pure parts: the route from the VPN's state, the page's navigation rule,
// the window's remembered place, the toolbar's channels.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { BROWSER_ACTIONS, BROWSER_CHANNELS, isBrowserAction, routeLabel } from '@shared/browserChannels'
import { CHANNELS, INVOKE_CHANNELS } from '@shared/channels'
import {
  defaultViewerBounds,
  loadViewerBounds,
  onScreen,
  sanitizeViewerBounds,
  saveViewerBounds,
  TOOLBAR_HEIGHT,
  VIEWER_BOUNDS_FILE,
  VIEWER_MIN
} from '@main/browser/bounds'
import { hardenViewerPage, isViewerPage, setViewerSession } from '@main/browser/pageGuard'
import { browserRoute, loadErrorText, STRICT_OFF_TEXT, type TunnelFacts } from '@main/browser/route'
import { makeNavigationGuard, mayViewerNavigate, VIEWER_PARTITION, viewerPermission } from '@main/security'

const root = resolve(__dirname, '../..')
const read = (p: string): string => readFileSync(resolve(root, p), 'utf8')

const off: TunnelFacts = { proxyPort: null, status: 'off', strict: false, guard: null, exit: null }
const DE = { country: 'Germany', countryCode: 'DE' }

describe('маршрут страницы по состоянию VPN', () => {
  test('VPN подключён: всё через локальный прокси туннеля, страна выхода в подписи', () => {
    const r = browserRoute({ ...off, proxyPort: 40123, status: 'connected', exit: DE })
    expect(r.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:40123' })
    expect(r.view).toEqual({ kind: 'tunnel', up: true, country: 'Germany' })
    expect(routeLabel(r.view)).toBe('через VPN · Germany')
    expect(routeLabel(browserRoute({ ...off, proxyPort: 40123, status: 'connected' }).view)).toBe('через VPN')
  })

  test('VPN включён, туннель ещё не работает: страница ждёт у прокси, а не идёт напрямую', () => {
    for (const status of ['connecting', 'reconnecting', 'error'] as const) {
      const r = browserRoute({ ...off, proxyPort: 40123, status })
      expect(r.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:40123' })
      expect(r.view).toEqual({ kind: 'tunnel', up: false, country: null })
      expect(routeLabel(r.view)).toBe('VPN подключается')
    }
  })

  test('VPN выключен: как у компьютера, в подписи «без VPN»', () => {
    const r = browserRoute(off)
    expect(r.proxy).toEqual({ mode: 'system' })
    expect(r.view).toEqual({ kind: 'direct' })
    expect(routeLabel(r.view)).toBe('без VPN')
  })

  test('строгий режим без VPN: ничего не грузится и ничего не выходит', () => {
    const r = browserRoute({ ...off, strict: true, guard: 'Строгий режим: VPN выключен — Claude не запускается с адреса компьютера' })
    expect(r.view).toEqual({ kind: 'blocked', reason: 'VPN выключен — строгий режим' })
    expect(STRICT_OFF_TEXT).toBe('VPN выключен — строгий режим')
    // A dead local port: a request fails instead of leaving from the computer's own address.
    expect(r.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9' })
    expect(routeLabel(r.view)).toBe('строгий режим')
  })

  test('строгий режим, выход в необслуживаемой стране: причина — та, что у защиты', () => {
    const guard = 'Строгий режим: выход в Russia (RU) — Anthropic не обслуживает этот регион'
    const r = browserRoute({ proxyPort: 40123, status: 'connected', strict: true, guard, exit: { country: 'Russia', countryCode: 'RU' } })
    expect(r.view).toEqual({ kind: 'blocked', reason: guard })
    expect(r.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9' })
  })

  test('строгий режим с рабочим туннелем — обычный маршрут через VPN', () => {
    const r = browserRoute({ proxyPort: 40123, status: 'connected', strict: true, guard: null, exit: DE })
    expect(r.view.kind).toBe('tunnel')
  })

  test('ключ маршрута меняется с портом и состоянием, но не с подписью', () => {
    const a = browserRoute({ ...off, proxyPort: 40123, status: 'connecting' })
    const b = browserRoute({ ...off, proxyPort: 40123, status: 'connected', exit: DE })
    const c = browserRoute({ ...off, proxyPort: 40124, status: 'connected', exit: DE })
    expect(a.key).toBe(b.key)
    expect(b.key).not.toBe(c.key)
    expect(new Set([a.key, c.key, browserRoute(off).key, browserRoute({ ...off, strict: true, guard: 'x' }).key]).size).toBe(4)
  })

  test('причина незагруженной страницы — словами', () => {
    const tunnel = { kind: 'tunnel', up: true, country: null } as const
    expect(loadErrorText(-130, 'ERR_PROXY_CONNECTION_FAILED', tunnel)).toBe('VPN не отвечает — страница не открылась')
    expect(loadErrorText(-105, 'ERR_NAME_NOT_RESOLVED', { kind: 'tunnel', up: false, country: null })).toBe('VPN не отвечает — страница не открылась')
    expect(loadErrorText(-105, 'ERR_NAME_NOT_RESOLVED', { kind: 'direct' })).toBe('Сайт с таким адресом не найден')
    expect(loadErrorText(-106, 'ERR_INTERNET_DISCONNECTED', { kind: 'direct' })).toBe('Нет сети')
    expect(loadErrorText(-999, 'ERR_SOMETHING', tunnel)).toBe('Страница не открылась: ERR_SOMETHING')
    expect(loadErrorText(-999, '', tunnel)).toBe('Страница не открылась')
  })
})

describe('навигация страницы «Просмотра»', () => {
  test('сама страница — только http(s)', () => {
    expect(mayViewerNavigate('https://claude.ai/x', true)).toBe(true)
    expect(mayViewerNavigate('http://localhost:5173/', true)).toBe(true)
    for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ms-msdt:/id', 'about:blank', 'data:text/html,x', 'blob:https://a/1', 'chrome://gpu', 'not a url', '']) {
      expect(mayViewerNavigate(bad, true), bad).toBe(false)
    }
  })

  test('фрейм в странице — ещё about:, blob: и data:, но не файл и не обработчик протокола', () => {
    for (const ok of ['https://x.claudeusercontent.com/', 'about:blank', 'about:srcdoc', 'blob:https://claude.ai/1', 'data:text/html,x']) {
      expect(mayViewerNavigate(ok, false), ok).toBe(true)
    }
    for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ms-msdt:/id', 'tg://socks', 'chrome://gpu']) {
      expect(mayViewerNavigate(bad, false), bad).toBe(false)
    }
  })

  test('разрешения: только запись в буфер обмена', () => {
    expect(viewerPermission('clipboard-sanitized-write')).toBe(true)
    for (const p of ['clipboard-read', 'media', 'geolocation', 'notifications', 'openExternal', 'fullscreen', 'display-capture', 'fileSystem', 'unknown', '']) {
      expect(viewerPermission(p), p).toBe(false)
    }
  })

  test('исключение из общего запрета — только по сессии «Просмотра», остальным запрет остаётся', () => {
    const viewerSession = { id: 'viewer' } as never
    const appSession = { id: 'app' } as never
    // Until «Просмотр» has opened there is no such session: nothing is exempt.
    expect(isViewerPage({ session: appSession })).toBe(false)
    setViewerSession(viewerSession)
    expect(isViewerPage({ session: viewerSession })).toBe(true)
    expect(isViewerPage({ session: appSession })).toBe(false)

    // The app's own windows keep the app-wide guard: the web is never loaded into them.
    const packaged = makeNavigationGuard(undefined, [resolve(root, 'out/renderer/index.html'), resolve(root, 'out/renderer/browser.html')])
    expect(packaged('https://claude.ai/')).toBe(false)
    expect(packaged('https://example.com/')).toBe(false)

    const window = read('src/main/window.ts')
    // The exemption is the first thing decided, and it is by `isViewerPage` alone.
    expect(window).toMatch(/if \(isViewerPage\(contents\)\) \{\s+hardenViewerPage\(contents\)\s+return\s+\}/)
    expect(window.indexOf('isViewerPage(contents)')).toBeLessThan(window.indexOf("contents.on('will-navigate'"))
    expect(VIEWER_PARTITION).toBe('persist:qclod-browser')
  })

  test('правила страницы: новое окно — та же страница, не веб — отказ, webview — нет', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>()
    let open: ((d: { url: string }) => { action: string }) | null = null
    const loaded: string[] = []
    const contents = {
      setWindowOpenHandler: (h: typeof open) => void (open = h),
      on: (name: string, h: (...args: unknown[]) => void) => void handlers.set(name, h),
      isDestroyed: () => false,
      loadURL: async (url: string) => void loaded.push(url)
    }
    hardenViewerPage(contents as never)
    const prevented = (name: string, ...args: unknown[]): boolean => {
      let stopped = false
      const e = { preventDefault: () => void (stopped = true), ...(typeof args[0] === 'object' ? (args[0] as object) : {}) }
      handlers.get(name)!(e, ...(typeof args[0] === 'object' ? args.slice(1) : args))
      return stopped
    }
    expect(prevented('will-frame-navigate', { url: 'https://claude.ai/', isMainFrame: true })).toBe(false)
    expect(prevented('will-frame-navigate', { url: 'file:///C:/x', isMainFrame: true })).toBe(true)
    expect(prevented('will-frame-navigate', { url: 'about:blank', isMainFrame: true })).toBe(true)
    expect(prevented('will-frame-navigate', { url: 'about:blank', isMainFrame: false })).toBe(false)
    expect(prevented('will-redirect', 'https://example.com/', false, true)).toBe(false)
    expect(prevented('will-redirect', 'ms-msdt:/id', false, true)).toBe(true)
    expect(prevented('will-attach-webview')).toBe(true)
    // window.open never makes a window; a web address loads in the same view, anything else is dropped.
    expect(open!({ url: 'https://claude.ai/new' })).toEqual({ action: 'deny' })
    expect(open!({ url: 'file:///C:/x' })).toEqual({ action: 'deny' })
    return new Promise<void>((done) =>
      setImmediate(() => {
        expect(loaded).toEqual(['https://claude.ai/new'])
        done()
      })
    )
  })

  test('страница «Просмотра» создаётся в песочнице, без preload и без Node', () => {
    const viewer = read('src/main/browser/viewer.ts')
    const page = /new WebContentsView\(\{\s*webPreferences: \{([^}]*)\}/.exec(viewer)?.[1] ?? ''
    expect(page).toContain('session: s')
    expect(page).toContain('sandbox: true')
    expect(page).toContain('contextIsolation: true')
    expect(page).toContain('nodeIntegration: false')
    expect(page).not.toContain('preload')
    expect(viewer).toContain('session.fromPartition(VIEWER_PARTITION)')
    expect(viewer).toContain('setPermissionRequestHandler')
    expect(viewer).toContain('closeAllConnections')
  })
})

describe('окно «Просмотра»: место', () => {
  test('запись приводится к разумным размерам, место — только парой целых', () => {
    expect(sanitizeViewerBounds({ x: 10.4, y: 20, width: 900, height: 700, maximized: true })).toEqual({ x: 10, y: 20, width: 900, height: 700, maximized: true })
    expect(sanitizeViewerBounds({ width: 10, height: 10 })).toEqual({ ...VIEWER_MIN, maximized: false })
    expect(sanitizeViewerBounds({ x: 5, width: 900, height: 700 })).toEqual({ width: 900, height: 700, maximized: false })
    expect(sanitizeViewerBounds({ x: 1e9, y: 0, width: 900, height: 700 })).toEqual({ width: 900, height: 700, maximized: false })
    for (const bad of [null, 'x', [], { width: 'a' }, { width: 900 }, { width: NaN, height: 700 }]) {
      expect(sanitizeViewerBounds(bad)).toEqual(defaultViewerBounds())
    }
  })

  test('место вне экранов забывается, размер остаётся', () => {
    const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }]
    const inside = { x: 100, y: 100, width: 900, height: 700, maximized: false }
    expect(onScreen(inside, screens)).toEqual(inside)
    expect(onScreen({ ...inside, x: 3000 }, screens)).toEqual({ width: 900, height: 700, maximized: false })
    expect(onScreen({ ...inside, y: -500 }, screens)).toEqual({ width: 900, height: 700, maximized: false })
    expect(onScreen({ ...inside, x: 3000 }, [...screens, { x: 1920, y: 0, width: 1920, height: 1040 }])).toEqual({ ...inside, x: 3000 })
  })

  test('сохраняется и читается; битый файл — размеры по умолчанию', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qclod-viewer-'))
    try {
      expect(loadViewerBounds(dir)).toEqual(defaultViewerBounds())
      saveViewerBounds(dir, { x: 1, y: 2, width: 800, height: 600, maximized: false })
      expect(loadViewerBounds(dir)).toEqual({ x: 1, y: 2, width: 800, height: 600, maximized: false })
      writeFileSync(join(dir, VIEWER_BOUNDS_FILE), '{ not json')
      expect(loadViewerBounds(dir)).toEqual(defaultViewerBounds())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('высота панели одна в main и в CSS', () => {
    expect(read('src/renderer/styles/browser.css')).toContain(`height: ${TOOLBAR_HEIGHT}px;`)
  })
})

describe('каналы «Просмотра»', () => {
  test('имена уникальны и не пересекаются с каналами окна приложения', () => {
    const names = Object.values(BROWSER_CHANNELS)
    expect(new Set(names).size).toBe(names.length)
    expect(Object.isFrozen(BROWSER_CHANNELS)).toBe(true)
    const app = new Set<string>(Object.values(CHANNELS))
    for (const n of names) {
      expect(n.startsWith('browser:')).toBe(true)
      expect(app.has(n)).toBe(false)
    }
  })

  test('действия панели — только из списка', () => {
    for (const a of BROWSER_ACTIONS) expect(isBrowserAction(a)).toBe(true)
    for (const bad of ['', 'close', 'eval', 1, null, undefined, ['back']]) expect(isBrowserAction(bad)).toBe(false)
  })

  test('preload панели не делит модулей с preload окна, а main проверяет отправителя и значения', () => {
    const preload = read('src/preload/browser.ts')
    const imports = [...preload.matchAll(/from '([^']+)'/g)].map((m) => m[1])
    expect(imports).toEqual(['electron', '../shared/browserChannels'])
    expect(read('src/shared/browserChannels.ts')).not.toMatch(/^import /m)
    expect(read('src/preload/index.ts')).not.toContain('browserChannels')
    const viewer = read('src/main/browser/viewer.ts')
    expect(viewer).toContain('e.sender === win.webContents')
    expect(viewer).toContain('isBrowserAction(action)')
    expect(viewer).toContain('normalizeAddress(text)')
  })

  test('ссылка с выбором места — invoke-канал window:openLink', () => {
    expect(CHANNELS.openLink).toBe('window:openLink')
    expect(INVOKE_CHANNELS).toContain('window:openLink')
    const ipc = read('src/main/ipc.ts')
    expect(ipc).toContain('isLinkPlace(place)')
    expect(ipc).not.toContain('shell.openExternal')
  })

  test('страница панели и её preload входят в сборку', () => {
    const config = read('electron.vite.config.ts')
    expect(config).toContain("browser: resolve(__dirname, 'src/preload/browser.ts')")
    expect(config).toContain("browser: resolve(__dirname, 'src/renderer/browser.html')")
    expect(read('electron-builder.yml')).toContain('- out/**/*')
  })
})
