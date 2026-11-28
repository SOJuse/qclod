// 1.0.1: vpn — the PAC file Qclod serves to the system: listed sites through the tunnel.
// 1.0.3: the rest goes as it went before — DIRECT, or to the proxy another VPN had set.

/** A marker in our PAC URL: a leftover of ours is recognised by it at the next start. */
export const PAC_PATH = '/qclod-vpn.pac'

/** A manual system proxy that was there before ours (another VPN in «system proxy» mode). */
export interface OtherProxy {
  /** host:port for http:// URLs; null — none for them. */
  http: string | null
  https: string | null
  socks: string | null
  /** ProxyOverride: hosts that went DIRECT with it; `<local>` — names without a dot. */
  bypass: string[]
}

const HOSTPORT = /^[a-z0-9.\-[\]:]+:\d{1,5}$/i

function hostPort(s: string): string | null {
  const v = s.trim().replace(/^[a-z0-9]+:\/\//i, '').replace(/\/+$/, '')
  return HOSTPORT.test(v) ? v : null
}

function bypassList(s: string | null): string[] {
  return (s ?? '')
    .split(/[;,\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x && /^[a-z0-9.*\-<>:[\]]+$/.test(x))
}

/**
 * Windows' ProxyServer: "host:port" for all, or "http=h:p;https=h:p;socks=h:p".
 * null — nothing usable (the proxy then counts as none).
 */
export function parseWindowsProxy(server: string | null, override: string | null): OtherProxy | null {
  if (!server || !server.trim()) return null
  let http: string | null = null
  let https: string | null = null
  let socks: string | null = null
  if (server.includes('=')) {
    for (const part of server.split(';')) {
      const [k, v] = part.split('=')
      const hp = v ? hostPort(v) : null
      if (!hp) continue
      const key = k!.trim().toLowerCase()
      if (key === 'http') http = hp
      else if (key === 'https') https = hp
      else if (key === 'socks') socks = hp
    }
  } else {
    http = https = hostPort(server.split(';')[0]!)
  }
  if (!http && !https && !socks) return null
  return { http, https, socks, bypass: bypassList(override) }
}

/** The same from macOS's `networksetup` answers (web, secure web, SOCKS; bypass domains). */
export function otherProxyOf(parts: { http: string | null; https: string | null; socks: string | null; bypass: string | null }): OtherProxy | null {
  const http = parts.http ? hostPort(parts.http) : null
  const https = parts.https ? hostPort(parts.https) : null
  const socks = parts.socks ? hostPort(parts.socks) : null
  if (!http && !https && !socks) return null
  return { http, https, socks, bypass: bypassList(parts.bypass) }
}

/** A short line for the window: what another program had set. */
export function describeOther(o: OtherProxy): string {
  const set = [...new Set([o.https, o.http, o.socks].filter((x): x is string => x !== null))]
  return set.join(', ')
}

/** What the old proxy answered for a scheme, as a PAC result: a missing one falls to socks=, then DIRECT. */
function fallbackFor(other: OtherProxy | null, scheme: 'http' | 'https'): string {
  if (!other) return 'DIRECT'
  const hp = scheme === 'https' ? other.https : other.http
  if (hp) return `PROXY ${hp}; DIRECT`
  if (other.socks) return `SOCKS ${other.socks}; DIRECT`
  return 'DIRECT'
}

/** One ProxyOverride entry against a host: a glob (as shExpMatch), or `<local>`. */
function bypassHit(entry: string, host: string): boolean {
  if (entry === '<local>') return !host.includes('.')
  const re = new RegExp(`^${entry.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
  return re.test(host)
}

export function pacScript(domains: readonly string[], port: number, other: OtherProxy | null = null): string {
  return [
    'function FindProxyForURL(url, host) {',
    '  host = host.toLowerCase();',
    `  var d = ${JSON.stringify([...domains])};`,
    '  for (var i = 0; i < d.length; i++) {',
    `    if (host === d[i] || dnsDomainIs(host, "." + d[i])) return "PROXY 127.0.0.1:${port}";`,
    '  }',
    `  var b = ${JSON.stringify(other?.bypass ?? [])};`,
    '  for (var j = 0; j < b.length; j++) {',
    '    if (b[j] === "<local>" ? host.indexOf(".") < 0 : shExpMatch(host, b[j])) return "DIRECT";',
    '  }',
    `  if (url.substring(0, 6).toLowerCase() === "https:") return ${JSON.stringify(fallbackFor(other, 'https'))};`,
    `  return ${JSON.stringify(fallbackFor(other, 'http'))};`,
    '}',
    ''
  ].join('\n')
}

/** What the script answers, for tests: the same rule in TypeScript ('proxy' — ours). */
export function pacDecision(
  domains: readonly string[],
  host: string,
  url = `https://${host}/`,
  other: OtherProxy | null = null
): string {
  const h = host.toLowerCase()
  if (domains.some((d) => h === d || h.endsWith(`.${d}`))) return 'proxy'
  if (other?.bypass.some((e) => bypassHit(e, h))) return 'DIRECT'
  return fallbackFor(other, url.toLowerCase().startsWith('https:') ? 'https' : 'http')
}
