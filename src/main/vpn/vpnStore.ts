// 1.0.1: vpn — vpn.json in userData. The link is kept sealed by the OS (safeStorage), never in the clear.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_VPN_SITES, isUserPort, parseSites, type VpnExit, type VpnMode } from '../../shared/vpn'
import type { SavedProxy } from './systemProxy'

export const VPN_FILE = 'vpn.json'

export interface VpnRecord {
  sealedLink: string | null
  autoConnect: boolean
  /** 1.0.3: «Только Claude» or «Claude + сайты» (the system PAC). */
  mode: VpnMode
  sites: string[]
  /** Our system PAC is set: what the user had before (restored on off/exit/next start). */
  savedProxy: SavedProxy | null
  /** The client we started, to end an orphan at the next start. */
  clientPid: number | null
  /** The SOCKS5 port for other apps, kept so Telegram's setup survives a restart. */
  socksPort: number | null
  /** 1.1.0: the port the person chose for the apps listener; null — «Авто» (`socksPort`, else the next free one). */
  fixedPort: number | null
  /** Защита аккаунта: no local Claude Code without a working, verified tunnel. */
  strict: boolean
  /** Claude Code gets the exit region's time zone and an English locale. */
  alignLocale: boolean
  /** The last verified exit, to notice a jump to another country. */
  lastExit: VpnExit | null
}

export function defaultVpnRecord(): VpnRecord {
  return {
    sealedLink: null,
    autoConnect: true,
    mode: 'claude',
    sites: [...DEFAULT_VPN_SITES],
    savedProxy: null,
    clientPid: null,
    socksPort: null,
    fixedPort: null,
    strict: false,
    alignLocale: true,
    lastExit: null
  }
}

function exitOf(v: unknown): VpnExit | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o['ip'] !== 'string' || typeof o['countryCode'] !== 'string' || !/^[A-Z]{2}$/.test(o['countryCode'])) return null
  return {
    ip: o['ip'],
    countryCode: o['countryCode'],
    country: typeof o['country'] === 'string' ? o['country'] : o['countryCode'],
    timezone: typeof o['timezone'] === 'string' && o['timezone'] ? o['timezone'] : null,
    at: typeof o['at'] === 'number' ? o['at'] : 0
  }
}

function savedProxyOf(v: unknown): SavedProxy | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  return {
    autoConfigUrl: typeof o['autoConfigUrl'] === 'string' ? o['autoConfigUrl'] : null,
    proxyEnable: typeof o['proxyEnable'] === 'number' ? o['proxyEnable'] : null,
    ...(typeof o['service'] === 'string' ? { service: o['service'] } : {})
  }
}

export function loadVpnRecord(dir: string): VpnRecord {
  const d = defaultVpnRecord()
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(dir, VPN_FILE), 'utf8'))
  } catch {
    return d
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d
  const o = raw as Record<string, unknown>
  return {
    sealedLink: typeof o['sealedLink'] === 'string' && o['sealedLink'] ? o['sealedLink'] : null,
    autoConnect: typeof o['autoConnect'] === 'boolean' ? o['autoConnect'] : d.autoConnect,
    mode: o['mode'] === 'sites' ? 'sites' : 'claude',
    sites: Array.isArray(o['sites']) ? parseSites(o['sites']) : d.sites,
    savedProxy: savedProxyOf(o['savedProxy']),
    clientPid: typeof o['clientPid'] === 'number' && Number.isInteger(o['clientPid']) ? o['clientPid'] : null,
    socksPort: isUserPort(o['socksPort']) ? o['socksPort'] : null,
    fixedPort: isUserPort(o['fixedPort']) ? o['fixedPort'] : null,
    strict: typeof o['strict'] === 'boolean' ? o['strict'] : d.strict,
    alignLocale: typeof o['alignLocale'] === 'boolean' ? o['alignLocale'] : d.alignLocale,
    lastExit: exitOf(o['lastExit'])
  }
}

export function saveVpnRecord(dir: string, rec: VpnRecord): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, VPN_FILE), JSON.stringify(rec, null, 2), { encoding: 'utf8', mode: 0o600 })
}
