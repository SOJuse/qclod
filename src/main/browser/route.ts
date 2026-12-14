// 1.1.0: «Просмотр» — how its pages go out, decided from the VPN's state. Pure: viewer.ts applies it.
import type { BrowserRouteView } from '../../shared/browserChannels'
import type { VpnExit, VpnStatus } from '../../shared/vpn'

/** What the route is decided from (VpnService: localProxyPort(), view(), guardReason()). */
export interface TunnelFacts {
  /** The VPN is on — its local proxy's port (a dead one while there is no listener); off — null. */
  proxyPort: number | null
  status: VpnStatus
  strict: boolean
  /** Strict mode's reason not to let anything out now; null — none. */
  guard: string | null
  exit: Pick<VpnExit, 'country' | 'countryCode'> | null
}

/** Electron's `session.setProxy` config. */
export type ProxyPlan = { mode: 'fixed_servers'; proxyRules: string } | { mode: 'system' }

export interface BrowserRoute {
  view: BrowserRouteView
  proxy: ProxyPlan
  /** Two routes with one key need no new proxy and no dropped connections. */
  key: string
}

/** «discard»: nothing listens there, so a request through it fails instead of going direct. */
const DEAD_PORT = 9

export const STRICT_OFF_TEXT = 'VPN выключен — строгий режим'

const through = (port: number): ProxyPlan => ({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${port}` })

/**
 * The VPN on — every request through its local proxy, even while the tunnel is
 * down (the page waits, it does not go from the computer's own address). Off —
 * the computer's way. Strict mode with no usable tunnel — nothing is loaded,
 * and what is already open is cut off.
 */
export function browserRoute(vpn: TunnelFacts): BrowserRoute {
  if (vpn.strict && vpn.guard !== null) {
    const reason = vpn.proxyPort === null ? STRICT_OFF_TEXT : vpn.guard
    return { view: { kind: 'blocked', reason }, proxy: through(DEAD_PORT), key: 'blocked' }
  }
  if (vpn.proxyPort !== null) {
    const country = vpn.exit ? vpn.exit.country || vpn.exit.countryCode : null
    return {
      view: { kind: 'tunnel', up: vpn.status === 'connected', country },
      proxy: through(vpn.proxyPort),
      key: `tunnel:${vpn.proxyPort}`
    }
  }
  return { view: { kind: 'direct' }, proxy: { mode: 'system' }, key: 'direct' }
}

/** Chromium's net errors that mean the proxy (the tunnel) did not carry the request. */
const PROXY_ERRORS = new Set([-111, -130, -336])

/** Why the page did not open, in words (`did-fail-load`). */
export function loadErrorText(code: number, description: string, view: BrowserRouteView): string {
  if (view.kind === 'tunnel' && (PROXY_ERRORS.has(code) || !view.up)) return 'VPN не отвечает — страница не открылась'
  if (code === -106) return 'Нет сети'
  if (code === -105) return 'Сайт с таким адресом не найден'
  if (code === -118 || code === -7) return 'Сайт не отвечает'
  return `Страница не открылась${description ? `: ${description}` : ''}`
}
