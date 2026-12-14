// 1.1.0: «Просмотр» — the bridge of its toolbar page, and of nothing else.
//
// The web page itself has no preload at all. This one must build into a single
// file (a sandboxed preload cannot load a chunk), so it shares no module with
// the app window's preload: its channels live in shared/browserChannels.ts.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { BROWSER_CHANNELS, type BrowserAction, type BrowserState } from '../shared/browserChannels'

const api = {
  platform: process.platform,
  /** What to draw now; null — this page is not the open viewer's toolbar. */
  get: (): Promise<BrowserState | null> => ipcRenderer.invoke(BROWSER_CHANNELS.get),
  /** The address field's text; false — main did not take it for a web address. */
  navigate: (text: string): Promise<boolean> => ipcRenderer.invoke(BROWSER_CHANNELS.navigate, text),
  action: (action: BrowserAction): Promise<void> => ipcRenderer.invoke(BROWSER_CHANNELS.action, action),
  onState: (cb: (state: BrowserState) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, state: BrowserState): void => cb(state)
    ipcRenderer.on(BROWSER_CHANNELS.state, listener)
    return () => ipcRenderer.removeListener(BROWSER_CHANNELS.state, listener)
  }
}

export type QclodBrowserApi = typeof api

contextBridge.exposeInMainWorld('qclodBrowser', api)
