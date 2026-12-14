// 1.0.1: vpn — what the window knows about the VPN. Never the link's secrets.

export type VpnStatus = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'error'

/** 1.0.3: «Только Claude» — the tunnel for Claude Code (and Telegram) alone; «Claude + сайты» — plus the system PAC. */
export type VpnMode = 'claude' | 'sites'

/**
 * The listed sites in «Claude + сайты»: on — our PAC is set; blocked — another
 * program's PAC is in force and is left alone; unsupported — no system PAC here;
 * off — the mode is «Только Claude» or the VPN is off.
 */
export type VpnSitesState = 'off' | 'on' | 'blocked' | 'unsupported'

/** «Проверить»: through the tunnel — the delay to api.anthropic.com and the exit address; and the address without it. */
export interface VpnCheck {
  at: number
  anthropicMs: number | null
  tunnelIp: string | null
  /** The address Qclod itself goes out from (directly or through another VPN). */
  directIp: string | null
  error: string | null
}

/**
 * Защита аккаунта: where the tunnel comes out, as a geo service sees it from
 * inside the tunnel. Country and time zone are what Claude's servers see too.
 */
export interface VpnExit {
  ip: string
  /** ISO 3166-1 alpha-2, upper case. */
  countryCode: string
  country: string
  /** IANA name (Europe/Berlin); null when the service did not say. */
  timezone: string | null
  at: number
}

/**
 * ok — the exit is in a region Anthropic serves; blocked — it is not (an
 * account used from there is the surest way to a ban); unknown — not checked
 * yet or the geo services did not answer.
 */
export type ExitVerdict = 'ok' | 'blocked' | 'unknown'

/**
 * Exits Anthropic does not serve (https://www.anthropic.com/supported-countries):
 * the ones a VPN client most often lands on by mistake. Not the whole list —
 * a country missing here is not a promise it is served.
 */
export const BLOCKED_EXIT_COUNTRIES: readonly string[] = Object.freeze([
  'RU', 'BY', 'CN', 'HK', 'MO', 'IR', 'KP', 'SY', 'CU', 'VE', 'AF', 'MM'
])

export function exitVerdictOf(exit: Pick<VpnExit, 'countryCode'> | null): ExitVerdict {
  if (!exit || !/^[A-Z]{2}$/.test(exit.countryCode)) return 'unknown'
  return BLOCKED_EXIT_COUNTRIES.includes(exit.countryCode) ? 'blocked' : 'ok'
}

/** Why Claude may not start in strict mode, in words; null — it may. */
export type GuardReason = string | null

export interface VpnView {
  status: VpnStatus
  /**
   * Строгий режим: without a working tunnel no local Claude Code process is
   * started at all (chats, login, the terminal), so nothing ever leaves from
   * the computer's own address.
   */
  strict: boolean
  /** Claude Code gets TZ and LANG of the exit's region, not the computer's. */
  alignLocale: boolean
  /** The last verified exit, if any. */
  exit: VpnExit | null
  exitVerdict: ExitVerdict
  /** The exit's country is not the one seen last time: Claude sees a jump. */
  exitChanged: boolean
  /** Strict mode refuses to start Claude now: the reason, or null. */
  guard: GuardReason
  mode: VpnMode
  sitesState: VpnSitesState
  /** Why the sites are not on, or what they chain to (another VPN's proxy), in words. */
  sitesNote: string | null
  /** Reconnecting: the try number and when the next one goes (ms since epoch). */
  retry: { attempt: number; at: number } | null
  /** The last «Проверить». */
  check: VpnCheck | null
  /** A link is stored (sealed). */
  configured: boolean
  /** Host of the stored link, no password. */
  host: string | null
  /** The #fragment of the link. */
  name: string | null
  autoConnect: boolean
  /** The user wants it on (survives a fall: reconnects). */
  enabled: boolean
  sites: string[]
  /** HEAD to api.anthropic.com through the tunnel, ms. */
  latencyMs: number | null
  lastError: string | null
  /** The OS can seal the link (safeStorage). */
  canStore: boolean
  /** The fixed local SOCKS5 port for other apps (Telegram): 127.0.0.1 only. */
  socksPort: number
  /** 1.1.0: the port the person chose for it; null — «Авто». */
  fixedPort: number | null
  /** The chosen port is taken by another program: the reason, in words. */
  portError: string | null
}

/** 1.1.0: a port a person may choose for the local listener. */
export const MIN_USER_PORT = 1024
export const MAX_USER_PORT = 65535

export function isUserPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_USER_PORT && value <= MAX_USER_PORT
}

/** What was typed into «Порт»: digits only, in range — the port; anything else — null. */
export function parsePortText(text: string): number | null {
  const t = text.trim()
  if (!/^\d{1,5}$/.test(t)) return null
  const n = Number(t)
  return isUserPort(n) ? n : null
}

/** What the person is told when the chosen port is taken. */
export function portBusyText(port: number): string {
  return `Порт ${port} занят другой программой. Выберите другой порт или «Авто».`
}

/** The first port tried for the SOCKS5 listener; kept across runs once chosen. */
export const DEFAULT_SOCKS_PORT = 10808

/** Telegram Desktop's own «add proxy» link: opening it offers to add and turn the proxy on. */
export function telegramProxyUrl(port: number): string {
  return `tg://socks?server=127.0.0.1&port=${port}`
}

/** Owner's presets (decision 3); subdomains are included by the PAC. */
export const DEFAULT_VPN_SITES: readonly string[] = Object.freeze([
  'anthropic.com',
  'claude.ai',
  'claude.com',
  'openai.com',
  'chatgpt.com',
  'oaistatic.com',
  'oaiusercontent.com',
  'gemini.google.com',
  'aistudio.google.com',
  'generativelanguage.googleapis.com',
  'x.com',
  'twitter.com',
  'twimg.com',
  'instagram.com',
  'cdninstagram.com',
  'facebook.com',
  'fbcdn.net',
  'youtube.com',
  'googlevideo.com',
  'ytimg.com',
  'discord.com',
  'discord.gg',
  'discordapp.com',
  'discordapp.net',
  'linkedin.com',
  'telegram.org',
  't.me',
  'telegram.me',
  'web.telegram.org',
  'notion.so',
  'medium.com',
  'spotify.com'
])

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** One domain per line (or comma/space); `*.`/scheme/path stripped, lowercased, unique, at most 500. */
export function parseSites(input: unknown): string[] {
  const raw = Array.isArray(input) ? input.join('\n') : typeof input === 'string' ? input : ''
  const out: string[] = []
  for (let part of raw.split(/[\s,;]+/)) {
    part = part.trim().toLowerCase()
    if (!part) continue
    part = part.replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^\*?\./, '').replace(/\.$/, '')
    if (DOMAIN.test(part) && !out.includes(part)) out.push(part)
    if (out.length >= 500) break
  }
  return out
}
