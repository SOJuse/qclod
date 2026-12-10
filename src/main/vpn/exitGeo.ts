// Защита аккаунта: where the tunnel comes out, read from a geo service's answer.
// The lookup itself goes through the tunnel (vpnService.ts, exitThroughProxy);
// this file only reads the answers, so it is tested without a network.
import type { VpnExit } from '../../shared/vpn'

/**
 * The geo services asked in turn, through the tunnel. Plain HTTPS GET with
 * `Connection: close`, HTTP/1.0 so the body is never chunked.
 */
export const GEO_SERVICES: ReadonlyArray<{ host: string; path: string }> = Object.freeze([
  { host: 'ipwho.is', path: '/?fields=success,ip,country,country_code,timezone' },
  { host: 'ipapi.co', path: '/json/' },
  { host: 'ipinfo.io', path: '/json' }
])

const IANA = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$|^(?:UTC|Etc\/[A-Za-z0-9+-]+)$/

/**
 * One service's JSON → the exit, or null when it is not an answer we trust
 * (no IP, no two-letter country, an explicit failure).
 */
export function parseExitGeo(body: string, at: number): VpnExit | null {
  let raw: unknown
  try {
    raw = JSON.parse(body.trim())
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o['success'] === false || o['error'] === true) return null
  const ip = typeof o['ip'] === 'string' ? o['ip'].trim() : ''
  if (!/^[0-9a-f.:]{3,45}$/i.test(ip)) return null
  // ipwho.is / ipapi.co: country_code; ipinfo.io: country (the code itself).
  const codeRaw =
    typeof o['country_code'] === 'string' ? o['country_code'] : typeof o['country'] === 'string' && o['country'].length === 2 ? o['country'] : ''
  const countryCode = codeRaw.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(countryCode) || countryCode === 'ZZ' || countryCode === 'XX') return null
  const nameRaw =
    typeof o['country_name'] === 'string' ? o['country_name'] : typeof o['country'] === 'string' && o['country'].length > 2 ? o['country'] : ''
  // ipwho.is: timezone is an object { id }; the others: a string.
  const tzField = o['timezone']
  const tzRaw =
    typeof tzField === 'string'
      ? tzField
      : tzField && typeof tzField === 'object' && typeof (tzField as Record<string, unknown>)['id'] === 'string'
        ? ((tzField as Record<string, unknown>)['id'] as string)
        : ''
  const timezone = IANA.test(tzRaw.trim()) ? tzRaw.trim() : null
  return { ip, countryCode, country: nameRaw.trim() || countryCode, timezone, at }
}
