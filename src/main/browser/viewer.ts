// 1.1.0: «Просмотр» — Qclod's own small window for a web page, through the VPN when it is on.
//
// One window for the app: a toolbar page of ours (browser.html, its own
// preload) and, under it, a WebContentsView with the page. The page lives in a
// session partition of its own — sandboxed, no preload, no Node — whose proxy
// follows the VPN (route.ts). Everything that decides something is in pure
// modules (route.ts, bounds.ts, shared/webLinks.ts, security.ts); this file
// only holds Electron's pieces together.
import { BrowserWindow, clipboard, ipcMain, screen, session, WebContentsView, type Session } from 'electron'
import { join } from 'node:path'
import {
  BROWSER_CHANNELS,
  isBrowserAction,
  type BrowserAction,
  type BrowserState
} from '../../shared/browserChannels'
import { WINDOW_BG } from '../../shared/theme'
import { normalizeAddress, webUrl } from '../../shared/webLinks'
import { VIEWER_PARTITION, viewerPermission } from '../security'
import { BROWSER_ENTRY, offScreen } from '../window'
import { loadViewerBounds, onScreen, saveViewerBounds, TOOLBAR_HEIGHT, VIEWER_MIN } from './bounds'
import { setViewerSession } from './pageGuard'
import { browserRoute, loadErrorText, type BrowserRoute, type TunnelFacts } from './route'

const BROWSER_PRELOAD = join(__dirname, '../preload/browser.js')
const TITLE = 'Просмотр'

export interface ViewerDeps {
  /** userData: where the window's place is kept. */
  dir: string
  /** The VPN's state now. */
  tunnel(): TunnelFacts
  /** «Открыть в браузере». */
  openExternal(url: string): Promise<void>
  /** Strict mode's «Настройки VPN». */
  openVpnSettings(): void
  log(message: string): void
}

export interface Viewer {
  /** Shows the window with this address (http or https; anything else is ignored). */
  open(url: string): void
  /** The VPN's state or ports changed: the proxy follows, the toolbar says how the page goes now. */
  syncRoute(): void
}

export function createViewer(deps: ViewerDeps): Viewer {
  let ses: Session | null = null
  let win: BrowserWindow | null = null
  let view: WebContentsView | null = null
  let route: BrowserRoute | null = null
  /** The route the session's proxy was last set for. */
  let appliedKey: string | null = null
  /** Proxy changes in order: a page is loaded only after the one it needs. */
  let applying: Promise<void> = Promise.resolve()
  /** The address in the bar: the one asked for, then wherever the page went. «Повторить» and a lifted block load it. */
  let wanted = ''
  /** Something of the web is in the view (not the empty page it starts with). */
  let loaded = false
  let failed: string | null = null

  const page = (): Electron.WebContents | null => (view && !view.webContents.isDestroyed() ? view.webContents : null)

  const state = (): BrowserState => {
    const wc = page()
    return {
      url: wanted,
      title: wc && loaded && failed === null ? wc.getTitle() : '',
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      route: (route ?? browserRoute(deps.tunnel())).view,
      error: failed
    }
  }

  const push = (): void => {
    if (!win || win.isDestroyed()) return
    const s = state()
    win.setTitle(s.title || TITLE)
    // The page hides while there is a message to read in its place (the toolbar page draws it).
    view?.setVisible(loaded && failed === null && s.route.kind !== 'blocked')
    if (!win.webContents.isDestroyed()) win.webContents.send(BROWSER_CHANNELS.state, s)
  }

  const layout = (): void => {
    if (!win || win.isDestroyed() || !view) return
    const [width = 0, height = 0] = win.getContentSize()
    view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT) })
  }

  const ensureSession = (): Session => {
    if (ses) return ses
    const made = session.fromPartition(VIEWER_PARTITION)
    // Nothing is granted but writing to the clipboard; a download keeps Electron's own save dialog.
    made.setPermissionRequestHandler((_wc, permission, done) => done(viewerPermission(permission)))
    made.setPermissionCheckHandler((_wc, permission) => viewerPermission(permission))
    setViewerSession(made)
    ses = made
    return made
  }

  /** The session's proxy in step with the VPN; resolves once it is in force. */
  const applyRoute = (): Promise<void> => {
    const s = ensureSession()
    const next = browserRoute(deps.tunnel())
    route = next
    if (next.key !== appliedKey) {
      appliedKey = next.key
      applying = applying
        .then(async () => {
          await s.setProxy(next.proxy)
          // What was open under the old route must not outlive it.
          await s.closeAllConnections()
        })
        .catch((e: unknown) => deps.log(`Просмотр: не удалось сменить прокси: ${(e as Error).message}`))
    }
    return applying
  }

  const load = (url: string): void => {
    wanted = url
    failed = null
    void applyRoute().then(() => {
      const wc = page()
      if (!wc || wanted !== url) return
      if (route?.view.kind === 'blocked') {
        wc.stop()
        push()
        return
      }
      wc.loadURL(url).catch(() => undefined)
    })
    push()
  }

  const ensureWindow = (): BrowserWindow => {
    if (win && !win.isDestroyed()) return win
    const s = ensureSession()
    const bounds = onScreen(
      loadViewerBounds(deps.dir),
      screen.getAllDisplays().map((d) => d.workArea)
    )
    const made = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      ...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
      minWidth: VIEWER_MIN.width,
      minHeight: VIEWER_MIN.height,
      show: false,
      title: TITLE,
      backgroundColor: WINDOW_BG,
      autoHideMenuBar: true,
      // e2e: as the app's window, off every screen (window.ts).
      ...(offScreen ? { x: -20000, y: -20000, skipTaskbar: true } : {}),
      webPreferences: { preload: BROWSER_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true }
    })
    if (process.platform !== 'darwin') made.setMenuBarVisibility(false)
    if (bounds.maximized && !offScreen) made.maximize()

    const pageView = new WebContentsView({
      webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    pageView.setBackgroundColor(WINDOW_BG)
    pageView.setVisible(false)
    made.contentView.addChildView(pageView)
    const wc = pageView.webContents
    // No address of the computer leaks past the proxy through WebRTC.
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')

    win = made
    view = pageView
    loaded = false
    failed = null
    layout()

    // The title is the page's, not the toolbar's.
    made.on('page-title-updated', (e) => e.preventDefault())
    made.on('resize', layout)
    made.on('close', () => {
      try {
        const b = made.getNormalBounds()
        saveViewerBounds(deps.dir, { ...b, maximized: made.isMaximized() })
      } catch (e) {
        deps.log(`Просмотр: не удалось запомнить место окна: ${(e as Error).message}`)
      }
    })
    made.on('closed', () => {
      if (win === made) win = null
      if (view === pageView) view = null
      if (!wc.isDestroyed()) wc.close()
    })
    made.webContents.on('did-finish-load', push)

    wc.on('did-start-loading', push)
    wc.on('did-stop-loading', push)
    // Only a page of the web counts: Chromium's own error page is not one.
    wc.on('did-navigate', (_e, url) => {
      if (!webUrl(url)) return
      wanted = url
      loaded = true
      failed = null
      push()
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame && webUrl(url)) wanted = url
      push()
    })
    wc.on('page-title-updated', push)
    // -3 is a load another one cut short, not a failure.
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      if (webUrl(url)) wanted = url
      failed = loadErrorText(code, description, (route ?? browserRoute(deps.tunnel())).view)
      push()
    })

    const devServer = process.env['ELECTRON_RENDERER_URL']
    if (devServer) void made.loadURL(new URL('browser.html', devServer.endsWith('/') ? devServer : devServer + '/').toString())
    else void made.loadFile(BROWSER_ENTRY)
    made.once('ready-to-show', () => (offScreen ? made.showInactive() : made.show()))
    return made
  }

  const act = (action: BrowserAction): void => {
    const wc = page()
    const url = state().url
    switch (action) {
      case 'back':
        if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        return
      case 'forward':
        if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        return
      case 'reload':
        // Nothing loaded, or the load failed: the address asked for, again.
        if (wc && loaded && failed === null && route?.view.kind !== 'blocked') wc.reload()
        else if (url) load(url)
        return
      case 'stop':
        wc?.stop()
        return
      case 'copy':
        if (url) clipboard.writeText(url)
        return
      case 'external':
        if (webUrl(url)) void deps.openExternal(url).catch(() => undefined)
        return
      case 'vpnSettings':
        deps.openVpnSettings()
        return
    }
  }

  // The toolbar's IPC: only from the toolbar page of the window that is open now.
  const fromToolbar = (e: Electron.IpcMainInvokeEvent): boolean =>
    win !== null && !win.isDestroyed() && e.sender === win.webContents
  ipcMain.handle(BROWSER_CHANNELS.get, (e) => (fromToolbar(e) ? state() : null))
  ipcMain.handle(BROWSER_CHANNELS.navigate, (e, text: unknown) => {
    if (!fromToolbar(e) || typeof text !== 'string' || text.length > 8192) return false
    const url = normalizeAddress(text)
    if (url === null) return false
    load(url)
    return true
  })
  ipcMain.handle(BROWSER_CHANNELS.action, (e, action: unknown) => {
    if (fromToolbar(e) && isBrowserAction(action)) act(action)
  })

  return {
    open(url) {
      if (!webUrl(url)) return
      const w = ensureWindow()
      load(url)
      if (offScreen) return
      if (w.isMinimized()) w.restore()
      if (w.isVisible()) w.focus()
    },
    syncRoute() {
      // Never opened: the route is read when the window first opens.
      if (!ses) return
      const wasBlocked = route?.view.kind === 'blocked'
      void applyRoute().then(() => {
        const wc = page()
        if (!wc) return
        if (route?.view.kind === 'blocked') wc.stop()
        else if (wasBlocked) {
          // The block is lifted: what was open or asked for loads now.
          const url = state().url
          if (url) load(url)
        }
        push()
      })
      push()

    }
  }
}
