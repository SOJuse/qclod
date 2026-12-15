import type { QclodBrowserApi } from '../../preload/browser'

declare global {
  interface Window {
    /** The toolbar page of «Просмотр» only (preload/browser.ts); the app's window has `qclod`. */
    qclodBrowser: QclodBrowserApi
  }
}

export {}
