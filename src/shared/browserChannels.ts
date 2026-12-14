// 1.1.0: «Просмотр» — what its toolbar page and main say to each other.
//
// A file of its own, imported by the toolbar's preload and by main only: the
// two preloads are sandboxed and must each build into one file, so they share
// no module (channels.ts belongs to the app window's preload).

export const BROWSER_CHANNELS = Object.freeze({
  // toolbar -> main (invoke)
  get: 'browser:get',
  navigate: 'browser:navigate',
  action: 'browser:action',
  // main -> toolbar (event)
  state: 'browser:state'
} as const)

/** What a button of the toolbar asks for. */
export const BROWSER_ACTIONS = ['back', 'forward', 'reload', 'stop', 'copy', 'external', 'vpnSettings'] as const
export type BrowserAction = (typeof BROWSER_ACTIONS)[number]

export function isBrowserAction(value: unknown): value is BrowserAction {
  return typeof value === 'string' && (BROWSER_ACTIONS as readonly string[]).includes(value)
}

/**
 * How the page goes out: through the VPN's tunnel (`up` — it works now;
 * `country` — the exit, once known), without it, or not at all (strict mode).
 */
export type BrowserRouteView =
  | { kind: 'tunnel'; up: boolean; country: string | null }
  | { kind: 'direct' }
  | { kind: 'blocked'; reason: string }

/** The tunnel indicator's words. */
export function routeLabel(view: BrowserRouteView): string {
  if (view.kind === 'direct') return 'без VPN'
  if (view.kind === 'blocked') return 'строгий режим'
  if (!view.up) return 'VPN подключается'
  return view.country ? `через VPN · ${view.country}` : 'через VPN'
}

/** Everything the toolbar draws. */
export interface BrowserState {
  /** The page's address, or the one asked for while nothing is loaded. */
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  route: BrowserRouteView
  /** The page did not load: the reason, in words. */
  error: string | null
}
