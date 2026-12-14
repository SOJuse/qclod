// 1.1.0: web links — which of them open in Qclod's own «Просмотр» (through the VPN) and which in the browser.

/** «Открывать ссылки»: Claude's own in Qclod and the rest in the browser; all in Qclod; all in the browser. */
export type LinkOpenMode = 'claude' | 'all' | 'browser'

export const LINK_OPEN_MODES: readonly LinkOpenMode[] = ['claude', 'all', 'browser']

export const DEFAULT_LINK_OPEN_MODE: LinkOpenMode = 'claude'

export const LINK_OPEN_LABEL: Record<LinkOpenMode, string> = {
  claude: 'Claude — в Qclod, остальное — в браузере',
  all: 'Все — в Qclod',
  browser: 'Все — в браузере'
}

export function isLinkOpenMode(value: unknown): value is LinkOpenMode {
  return typeof value === 'string' && (LINK_OPEN_MODES as readonly string[]).includes(value)
}

/** Where a link is shown: Qclod's «Просмотр» or the system browser. */
export type LinkPlace = 'inside' | 'browser'

export function isLinkPlace(value: unknown): value is LinkPlace {
  return value === 'inside' || value === 'browser'
}

/** Claude's and Anthropic's sites: the name itself and every subdomain. */
const CLAUDE_DOMAINS: readonly string[] = ['claude.ai', 'claude.site', 'claude.com', 'anthropic.com']
/** Artifact content is served from subdomains only; the bare name is not a page of Claude's. */
const CLAUDE_SUBDOMAINS_ONLY: readonly string[] = ['claudeusercontent.com']

/** A host name of Claude's (claude.ai, *.claude.ai, claude.site, claude.com, anthropic.com, *.claudeusercontent.com). */
export function isClaudeHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (h === '') return false
  if (CLAUDE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`))) return true
  return CLAUDE_SUBDOMAINS_ONLY.some((d) => h.endsWith(`.${d}`))
}

/** A plain web address (http or https, with a host), parsed; anything else — null. */
export function webUrl(url: unknown): URL | null {
  if (typeof url !== 'string' || url.length > 8192) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  return parsed.hostname === '' ? null : parsed
}

export function isClaudeUrl(url: unknown): boolean {
  const parsed = webUrl(url)
  return parsed !== null && isClaudeHost(parsed.hostname)
}

/**
 * A sign-in page: always the system browser's. The person's passkeys, password
 * manager and Google account live there, and Google refuses to sign in inside
 * an embedded window; the code comes back to Qclod by itself.
 */
export function isSignInUrl(url: URL): boolean {
  return /\/oauth\/authorize\b/.test(url.pathname)
}

/**
 * Where a link goes. `force` is the person's own choice for this one link (the
 * link menu, a card's «Открыть»); without it the setting decides. Not a plain
 * web address — null: it goes nowhere.
 */
export function linkPlace(url: unknown, mode: LinkOpenMode, force?: LinkPlace): LinkPlace | null {
  const parsed = webUrl(url)
  if (!parsed) return null
  if (force) return force
  if (mode === 'browser' || isSignInUrl(parsed)) return 'browser'
  if (mode === 'all') return 'inside'
  return isClaudeHost(parsed.hostname) ? 'inside' : 'browser'
}

/**
 * What was typed into the address field of «Просмотр»: an http(s) address as
 * it is, a bare host («claude.ai/new») with https in front; anything else
 * (another scheme, words) — null.
 */
export function normalizeAddress(text: string): string | null {
  const t = text.trim()
  if (t === '' || /\s/.test(t)) return null
  if (/^https?:\/\//i.test(t)) return webUrl(t)?.href ?? null
  // «localhost:5173» and «example.com:8080/x» are hosts with a port, not schemes.
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) return null
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)
  if (!local && !/^[^/:?#]+\.[^/:?#]+/.test(t)) return null
  return webUrl(`${local ? 'http' : 'https'}://${t}`)?.href ?? null
}
