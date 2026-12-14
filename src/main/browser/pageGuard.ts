// 1.1.0: «Просмотр» — which webContents are its pages, and the rules they navigate by.
//
// The app-wide guard (window.ts) keeps every webContents on Qclod's own pages.
// A page of «Просмотр» is the one exemption, and a narrow one: it is known by
// its session — the viewer's own partition, where nothing has a preload — and
// gets these rules instead of none.
import type { Session, WebContents } from 'electron'
import { mayViewerNavigate } from '../security'

let viewerSession: Session | null = null

/** Called by viewer.ts before it makes the page's view (`web-contents-created` fires inside the constructor). */
export function setViewerSession(session: Session): void {
  viewerSession = session
}

export function isViewerPage(contents: Pick<WebContents, 'session'>): boolean {
  return viewerSession !== null && contents.session === viewerSession
}

/**
 * A page of «Просмотр»: it may go anywhere on the web and nowhere else. A new
 * window is the same view going there (tabs are not here); file:, javascript:
 * and protocol handlers are dropped; no <webview>.
 */
export function hardenViewerPage(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (mayViewerNavigate(url, true)) {
      // After the handler returns: a load started inside it would be cut short by the denied open.
      setImmediate(() => {
        if (!contents.isDestroyed()) void contents.loadURL(url).catch(() => undefined)
      })
    }
    return { action: 'deny' }
  })
  // will-frame-navigate covers the page itself and every frame in it.
  contents.on('will-frame-navigate', (e) => {
    if (!mayViewerNavigate(e.url, e.isMainFrame)) e.preventDefault()
  })
  contents.on('will-redirect', (e, url, _isInPlace, isMainFrame) => {
    if (!mayViewerNavigate(url, isMainFrame)) e.preventDefault()
  })
  contents.on('will-attach-webview', (e) => {
    e.preventDefault()
  })
}
