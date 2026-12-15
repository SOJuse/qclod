// 1.0.1: vpn — the tunnel's client as Qclod's child: started, watched, restarted, ended.
// 1.0.3: sing-box (hysteria2 outbound, two local `mixed` listeners, no TUN). The tunnel is
// for Claude Code (its process gets HTTPS_PROXY), Telegram (a fixed SOCKS5 port) and, in
// «Claude + сайты», the listed sites (system PAC). Everything else goes the computer's way.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { get as httpsGet } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import {
  DEFAULT_SOCKS_PORT,
  DEFAULT_VPN_SITES,
  telegramProxyUrl,
  parseSites,
  exitVerdictOf,
  portBusyText,
  type VpnCheck,
  type VpnExit,
  type VpnMode,
  type VpnSitesState,
  type VpnStatus,
  type VpnView
} from '../../shared/vpn'
import type { SecretBox } from '../ssh/secretBox'
import { linkSecrets, parseHy2Link, singBoxConfig, type Hy2Link, type LocalPorts } from './link'
import { describeOther, PAC_PATH, pacScript, type OtherProxy } from './pac'
import { backoffMs, claudeProxyEnv, localeEnv, QUIET_ENV } from './proxyEnv'
import { GEO_SERVICES, parseExitGeo } from './exitGeo'
import type { SystemProxy } from './systemProxy'
import { loadVpnRecord, saveVpnRecord, type VpnRecord } from './vpnStore'

export interface ClientProcess {
  pid: number | undefined
  onLine(cb: (line: string) => void): void
  onExit(cb: (code: number | null) => void): void
  kill(): void
}

export interface VpnDeps {
  dir: string
  box: SecretBox
  /** null — no system PAC here (a test of «unsupported»). */
  systemProxy: SystemProxy | null
  binaryPath(): string
  /** Is the binary there (a fake client needs none). */
  binaryExists?(path: string): boolean
  /** Starts the client with `config` on its stdin: the secrets never touch the disk. */
  spawnClient?(binary: string, config: string): ClientProcess
  probe?(httpPort: number): Promise<number>
  /** The exit address through the local proxy, and Qclod's own (no tunnel). */
  ipThrough?(httpPort: number): Promise<string>
  ipDirect?(): Promise<string>
  /** Защита аккаунта: the exit's country and zone, asked through the local proxy. */
  exitThrough?(httpPort: number): Promise<VpnExit>
  freePort?(): Promise<number>
  /** Is this exact port free on 127.0.0.1 (for the fixed SOCKS5 port)? */
  portFree?(port: number): Promise<boolean>
  /** Ends an orphan of an earlier run if it is our client. */
  killOrphan?(pid: number): Promise<void>
  onChange(view: VpnView): void
  log(message: string): void
  setTimeout?(fn: () => void, ms: number): unknown
  clearTimeout?(t: unknown): void
  now?(): number
}

/** «discard»: nothing listens on it locally — a request through it fails instead of going direct. */
export const DEAD_PORT = 9

/** Strict mode: how long a new Claude process waits for the exit check under way. */
export const EXIT_WAIT_MS = 15_000

/** Waits for `p`, but no longer than `ms`; never throws. */
function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    if (typeof t === 'object' && t && 'unref' in t) (t as { unref(): void }).unref()
    p.then(
      () => (clearTimeout(t), resolve()),
      () => (clearTimeout(t), resolve())
    )
  })
}

/** How often the tunnel is checked while up, and the system proxy watched. */
export const PROBE_EVERY_MS = 30_000
export const WATCH_EVERY_MS = 10_000
export const JOURNAL_LINES = 200

const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')

/** sing-box's line: "ERROR[0001] [id 240ms] connection: …" → level and text. */
export function parseLogLine(line: string): { level: string; text: string } | null {
  const clean = stripAnsi(line).trim()
  const m = /^(TRACE|DEBUG|INFO|WARN|ERROR|FATAL|PANIC)\[\d+\]\s*(?:\[\d+ [^\]]*\]\s*)?(.*)$/.exec(clean)
  if (!m) return clean ? { level: 'INFO', text: clean } : null
  return { level: m[1]!, text: m[2]! }
}

/** A short reason in Russian from a sing-box error text (nothing secret: sing-box logs no password). */
export function friendlyReason(text: string): string {
  const t = text.toLowerCase()
  if (/authentication failed|status code: 40[134]/.test(t)) return 'Сервер не принял пароль — проверьте ссылку'
  const bind = /listen tcp 127\.0\.0\.1:(\d+): bind/.exec(t)
  if (bind || /only one usage of each socket|address already in use/.test(t))
    return `Порт 127.0.0.1${bind ? `:${bind[1]}` : ''} занят другой программой — Qclod возьмёт другой`
  if (/nxdomain|no such host|lookup .*(timeout|refused|failure)/.test(t)) return 'Не удаётся найти адрес сервера (DNS) — проверьте сеть и ссылку'
  if (/x509|certificate|crypto_error|tls: /.test(t)) return 'Сертификат сервера не прошёл проверку — проверьте sni/insecure в ссылке'
  if (/network is unreachable|no route to host|unreachable network/.test(t)) return 'Нет сети'
  if (/deadline exceeded|timeout|no recent network activity|idle/.test(t))
    return 'Сервер не отвечает — неверный obfs-пароль, порт закрыт или сеть не пропускает UDP'
  if (/executable file not found|enoent|no such file/.test(t)) return 'Не найден sing-box — переустановите Qclod'
  return text.replace(/^(start service|connection): /, '').slice(0, 200)
}

/** Connection lines of every request: their addresses are no one's business in a journal. */
const NOISE =
  /inbound (packet )?connection (from|to)|outbound (packet )?connection to|connection: (connection )?(upload|download) (finished|closed)|canceled by remote with error code 0/

export function nodeSpawnClient(binary: string, config: string, cwd?: string): ClientProcess {
  const child = spawn(binary, ['run', '-c', 'stdin', '--disable-color'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(cwd ? { cwd } : {})
  })
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(config)
  const lines: Array<(l: string) => void> = []
  const feed = (buf: Buffer): void => {
    for (const l of buf.toString('utf8').split(/\r?\n/)) if (l.trim()) lines.forEach((cb) => cb(l))
  }
  child.stdout?.on('data', feed)
  child.stderr?.on('data', feed)
  let exited = false
  const exits: Array<(c: number | null) => void> = []
  const done = (code: number | null): void => {
    if (exited) return
    exited = true
    exits.forEach((cb) => cb(code))
  }
  child.on('exit', (code) => done(code))
  child.on('error', (e) => {
    lines.forEach((cb) => cb(`FATAL[0000] ${e.message}`))
    done(null)
  })
  return {
    pid: child.pid,
    onLine: (cb) => lines.push(cb),
    onExit: (cb) => exits.push(cb),
    kill: () => {
      try {
        child.kill()
      } catch {
        /* gone */
      }
    }
  }
}

export function localPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createNetServer()
    s.once('error', () => resolve(false))
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
  })
}

export function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      const port = typeof a === 'object' && a ? a.port : 0
      s.close(() => resolve(port))
    })
  })
}

/** CONNECT host:443 through the local HTTP proxy, TLS, one request; the answer's body and the time to its first byte. */
function throughProxy(httpPort: number, host: string, req: string, timeoutMs: number): Promise<{ ms: number; body: string }> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    let firstMs = -1
    let raw = ''
    const timer = setTimeout(() => {
      creq.destroy()
      reject(new Error('timeout'))
    }, timeoutMs)
    const creq = request({ host: '127.0.0.1', port: httpPort, method: 'CONNECT', path: `${host}:443`, agent: false })
    creq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer)
        socket.destroy()
        reject(new Error(`proxy ${res.statusCode}`))
        return
      }
      const tls = tlsConnect({ socket, servername: host }, () => tls.write(req))
      tls.on('data', (d: Buffer) => {
        if (firstMs < 0) firstMs = Date.now() - started
        raw += d.toString('utf8')
      })
      tls.once('end', () => {
        clearTimeout(timer)
        resolve({ ms: firstMs, body: raw.slice(raw.indexOf('\r\n\r\n') + 4) })
      })
      tls.once('error', (e) => {
        clearTimeout(timer)
        if (firstMs >= 0) resolve({ ms: firstMs, body: raw.slice(raw.indexOf('\r\n\r\n') + 4) })
        else reject(e)
      })
    })
    creq.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    creq.end()
  })
}

/** HEAD https://api.anthropic.com through the local HTTP proxy: ms until the first answer. */
export async function probeThrough(httpPort: number, timeoutMs = 12000): Promise<number> {
  const r = await throughProxy(httpPort, 'api.anthropic.com', 'HEAD / HTTP/1.1\r\nHost: api.anthropic.com\r\nConnection: close\r\n\r\n', timeoutMs)
  if (r.ms < 0) throw new Error('no answer')
  return r.ms
}

const IP = /^\s*([0-9a-f.:]{3,45})\s*$/i

/** The exit address through the tunnel (api.ipify.org). */
export async function ipThroughProxy(httpPort: number): Promise<string> {
  const r = await throughProxy(httpPort, 'api.ipify.org', 'GET / HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n', 12000)
  const m = IP.exec(r.body)
  if (!m) throw new Error('bad answer')
  return m[1]!
}

/**
 * Защита аккаунта: the exit's country and time zone, asked from inside the
 * tunnel — the services in turn until one gives an answer we trust.
 */
export async function exitThroughProxy(httpPort: number, now: () => number = Date.now): Promise<VpnExit> {
  for (const s of GEO_SERVICES) {
    try {
      const r = await throughProxy(
        httpPort,
        s.host,
        `GET ${s.path} HTTP/1.0\r\nHost: ${s.host}\r\nUser-Agent: curl/8.7.1\r\nAccept: application/json\r\nConnection: close\r\n\r\n`,
        10000
      )
      const exit = parseExitGeo(r.body, now())
      if (exit) return exit
    } catch {
      // The next service.
    }
  }
  throw new Error('geo services did not answer')
}

/** Qclod's own address — directly or through another VPN, whatever the computer does. */
export function ipDirect(): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpsGet('https://api.ipify.org/', { timeout: 10000, agent: false }, (res) => {
      let body = ''
      res.on('data', (d: Buffer) => (body += d.toString('utf8')))
      res.on('end', () => {
        const m = IP.exec(body)
        if (m) resolve(m[1]!)
        else reject(new Error('bad answer'))
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

type ProbeState = 'none' | 'ok' | 'failing'

/** 1.1.0: the port the person chose is taken — said as it is, no other port is tried. */
class PortBusyError extends Error {}

export class VpnService {
  private rec: VpnRecord
  private status: VpnStatus = 'off'
  private enabled = false
  private ports: LocalPorts | null = null
  /** Claude's port of this run: kept when only the apps port changes, so running chats keep their proxy. */
  private httpPort: number | null = null
  private portError: string | null = null
  private portsReady: Promise<void> | null = null
  private child: ClientProcess | null = null
  private started = false
  private probeState: ProbeState = 'none'
  private wasConnected = false
  private attempt = 0
  private retryTimer: unknown = null
  private retry: { attempt: number; at: number } | null = null
  private probeTimer: unknown = null
  private watchTimer: ReturnType<typeof setInterval> | null = null
  private latencyMs: number | null = null
  private lastError: string | null = null
  private lastClientError: { text: string; at: number } | null = null
  private pac: { server: Server; port: number } | null = null
  private pacVersion = 0
  private pacApplied = false
  private other: OtherProxy | null = null
  private sitesState: VpnSitesState = 'off'
  private sitesNote: string | null = null
  /** Another program took the system proxy: ours is set again only by the person (the mode, «Подключить»). */
  private yielded = false
  private lastCheck: VpnCheck | null = null
  /** Защита аккаунта: the exit verified in this connection (null until it is). */
  private exit: VpnExit | null = null
  private exitChanged = false
  private exitLookup: Promise<void> | null = null
  private readonly journal: string[] = []
  private readonly setT: (fn: () => void, ms: number) => unknown
  private readonly clearT: (t: unknown) => void
  private readonly now: () => number

  constructor(private readonly deps: VpnDeps) {
    this.rec = loadVpnRecord(deps.dir)
    this.setT = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearT = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
    this.now = deps.now ?? Date.now
  }

  // ---- what the window sees ----

  private link(): Hy2Link | null {
    if (!this.rec.sealedLink) return null
    try {
      return parseHy2Link(this.deps.box.open(this.rec.sealedLink))
    } catch {
      return null
    }
  }

  view(): VpnView {
    const link = this.link()
    return {
      status: this.status,
      strict: this.rec.strict,
      alignLocale: this.rec.alignLocale,
      exit: this.exit,
      exitVerdict: exitVerdictOf(this.exit),
      exitChanged: this.exitChanged,
      guard: this.guardReason(),
      mode: this.rec.mode,
      sitesState: this.sitesState,
      sitesNote: this.sitesNote,
      retry: this.retry,
      check: this.lastCheck,
      configured: link !== null,
      host: link?.host ?? null,
      name: link?.name ?? null,
      autoConnect: this.rec.autoConnect,
      enabled: this.enabled,
      sites: [...this.rec.sites],
      latencyMs: this.latencyMs,
      lastError: this.lastError,
      canStore: this.deps.box.available(),
      socksPort: this.ports?.socks ?? this.rec.fixedPort ?? this.rec.socksPort ?? DEFAULT_SOCKS_PORT,
      fixedPort: this.rec.fixedPort,
      portError: this.portError
    }
  }

  /** The connection journal: the last 200 lines, no secrets, no per-request addresses. */
  journalLines(): string[] {
    return [...this.journal]
  }

  private note(text: string): void {
    let line = text
    const link = this.link()
    if (link) for (const s of linkSecrets(link)) line = line.split(s).join('***')
    const d = new Date(this.now())
    const hh = (n: number): string => String(n).padStart(2, '0')
    this.journal.push(`${hh(d.getHours())}:${hh(d.getMinutes())}:${hh(d.getSeconds())} ${line.slice(0, 400)}`)
    if (this.journal.length > JOURNAL_LINES) this.journal.splice(0, this.journal.length - JOURNAL_LINES)
  }

  private changed(): void {
    this.deps.onChange(this.view())
  }

  private save(): void {
    try {
      saveVpnRecord(this.deps.dir, this.rec)
    } catch (e) {
      this.deps.log(`VPN: не удалось сохранить настройки: ${(e as Error).message}`)
    }
  }

  // ---- settings ----

  /** An empty string forgets the link (and disconnects). Throws a short reason. */
  async setLink(text: string): Promise<VpnView> {
    if (text.trim() === '') {
      await this.disconnect()
      this.rec.sealedLink = null
      this.save()
      this.note('Ссылка забыта')
      this.changed()
      return this.view()
    }
    parseHy2Link(text)
    if (!this.deps.box.available()) throw new Error('Система не даёт зашифровать ссылку (safeStorage)')
    this.rec.sealedLink = this.deps.box.seal(text.trim())
    this.save()
    this.lastError = null
    this.note(`Ссылка сохранена: ${this.link()?.host ?? ''}`)
    if (this.enabled) await this.restartClient()
    this.changed()
    return this.view()
  }

  setOptions(o: {
    autoConnect?: boolean
    sites?: string[] | 'defaults'
    mode?: VpnMode
    strict?: boolean
    alignLocale?: boolean
    fixedPort?: number | null
  }): VpnView {
    if (typeof o.autoConnect === 'boolean') this.rec.autoConnect = o.autoConnect
    if (typeof o.strict === 'boolean' && o.strict !== this.rec.strict) {
      this.rec.strict = o.strict
      this.note(o.strict ? 'Строгий режим включён: без проверенного туннеля Claude не запускается' : 'Строгий режим выключен')
    }
    if (typeof o.alignLocale === 'boolean') this.rec.alignLocale = o.alignLocale
    if (o.sites === 'defaults') this.rec.sites = [...DEFAULT_VPN_SITES]
    else if (o.sites) this.rec.sites = parseSites(o.sites)
    const modeChanged = o.mode !== undefined && o.mode !== this.rec.mode
    if (o.mode) this.rec.mode = o.mode
    const portChanged = o.fixedPort !== undefined && o.fixedPort !== this.rec.fixedPort
    if (portChanged) this.rec.fixedPort = o.fixedPort ?? null
    this.save()
    if (portChanged) {
      this.note(this.rec.fixedPort === null ? 'Порт: авто' : `Порт: ${this.rec.fixedPort}`)
      void this.applyPort()
    }
    if (modeChanged) this.note(o.mode === 'sites' ? 'Режим: Claude + сайты' : 'Режим: только Claude')
    // A click on the mode is also «try again» after the sites gave way to another program.
    if (o.mode) void this.syncSites(true)
    else if (o.sites && this.pacApplied) void this.applySystemPac()
    this.changed()
    return this.view()
  }

  // ---- for Claude Code ----

  /**
   * Env for a new local Claude Code process. With the VPN on it always points at
   * our local proxy — even while the tunnel is down: Claude waits, it does not go direct.
   */
  async claudeEnv(): Promise<Record<string, string> | null> {
    // Strict mode with the VPN off: a dead proxy, never the computer's own address.
    if (!this.enabled) return this.rec.strict ? { ...claudeProxyEnv(DEAD_PORT), ...QUIET_ENV } : null
    await this.ensurePorts().catch(() => undefined)
    // Strict mode waits for the exit check under way, so the first chat already gets its zone.
    if (this.rec.strict && this.exitLookup) await settleWithin(this.exitLookup, EXIT_WAIT_MS)
    const blocked = this.rec.strict && exitVerdictOf(this.exit) === 'blocked'
    // No port could be had: a proxy nobody listens on, so the agent cannot go around the tunnel.
    const port = blocked ? DEAD_PORT : (this.ports?.http ?? DEAD_PORT)
    return {
      ...claudeProxyEnv(port),
      ...(this.rec.strict ? QUIET_ENV : {}),
      ...(this.rec.alignLocale && this.exit ? localeEnv(this.exit.timezone) : {})
    }
  }

  /**
   * Strict mode: why a local Claude Code process may not start now; null — it may.
   * Checked before a chat, a login or a terminal starts one (createDriver.ts, ipc.ts).
   */
  guardReason(): string | null {
    if (!this.rec.strict) return null
    if (!this.link()) return 'Строгий режим: VPN не настроен — вставьте ссылку в «Настройки → VPN» или выключите строгий режим'
    if (!this.enabled) return 'Строгий режим: VPN выключен — Claude не запускается с адреса компьютера'
    if (exitVerdictOf(this.exit) === 'blocked') {
      return `Строгий режим: выход в ${this.exit!.country} (${this.exit!.countryCode}) — Anthropic не обслуживает этот регион`
    }
    return null
  }

  /** The exit's country and zone, through the tunnel; remembered, a jump to another country noted. */
  private verifyExit(): Promise<void> {
    if (!this.ports) return Promise.resolve()
    if (this.exitLookup) return this.exitLookup
    const port = this.ports.http
    const run = (async (): Promise<void> => {
      let exit: VpnExit | null = null
      try {
        exit = await (this.deps.exitThrough ?? ((p: number) => exitThroughProxy(p, this.now)))(port)
      } catch {
        exit = null
      }
      if (!this.enabled || this.ports?.http !== port) return
      if (!exit) {
        this.note('Не удалось узнать страну выхода: геосервисы не ответили через туннель')
        this.changed()
        return
      }
      const prev = this.rec.lastExit
      this.exit = exit
      this.exitChanged = prev !== null && prev.countryCode !== exit.countryCode
      this.note(`Выход: ${exit.ip} · ${exit.country} (${exit.countryCode})${exit.timezone ? ` · ${exit.timezone}` : ''}`)
      if (this.exitChanged) {
        this.note(`Страна выхода сменилась: было ${prev!.countryCode}, стало ${exit.countryCode} — для аккаунта это выглядит как перелёт`)
      }
      if (exitVerdictOf(exit) === 'blocked') {
        const what = `Выход в ${exit.country}: Anthropic не обслуживает этот регион`
        this.note(this.rec.strict ? `${what} — Claude не запускается (строгий режим)` : `${what} — высокий риск бана`)
        this.deps.log(`VPN: ${what}`)
      }
      this.rec.lastExit = exit
      this.save()
      this.changed()
    })()
    this.exitLookup = run
    void run.finally(() => {
      if (this.exitLookup === run) this.exitLookup = null
    })
    return run
  }

  // ---- lifecycle ----

  /** At start: an orphan client and a leftover PAC of an earlier crash go; then auto-connect. */
  async startup(): Promise<void> {
    if (this.rec.clientPid !== null) {
      await this.deps.killOrphan?.(this.rec.clientPid).catch(() => undefined)
      this.rec.clientPid = null
      this.save()
    }
    const sp = this.deps.systemProxy
    if (sp) {
      try {
        if ((await sp.read()).ours) await sp.restore(this.rec.savedProxy)
      } catch (e) {
        this.deps.log(`VPN: не удалось вернуть системный прокси: ${(e as Error).message}`)
      }
      if (this.rec.savedProxy) {
        this.rec.savedProxy = null
        this.save()
      }
    }
    if (this.rec.autoConnect && this.link()) await this.connect()
  }

  async connect(): Promise<VpnView> {
    const link = this.link()
    if (!link) {
      this.lastError = 'Нет ссылки hysteria2:// — вставьте её в настройках VPN'
      this.status = 'error'
      this.changed()
      return this.view()
    }
    this.enabled = true
    this.attempt = 0
    this.lastError = null
    this.wasConnected = false
    this.yielded = false
    this.exit = null
    this.exitChanged = false
    this.note(`Подключение к ${link.host}${link.hop ? ` (порты ${link.hop})` : `:${link.port}`}`)
    if (link.pinSHA256) this.note('В ссылке есть pinSHA256: sing-box его не понимает, сертификат проверяется обычным способом')
    try {
      await this.ensurePorts()
    } catch (e) {
      this.failPorts(e)
      return this.view()
    }
    this.startClient()
    return this.view()
  }

  /** The local listeners' ports: the same for the whole run unless a port was taken. One pick at a time. */
  private ensurePorts(): Promise<void> {
    if (this.ports) return Promise.resolve()
    if (!this.portsReady) {
      const pick = (async () => {
        const free = this.deps.freePort ?? freeLocalPort
        const fixed = this.rec.fixedPort
        const socks = await this.pickSocksPort(fixed)
        let http = this.httpPort ?? (await free())
        // The system may hand out the very port the person chose: Claude's listener takes another.
        for (let i = 0; i < 5 && http === socks; i++) http = await free()
        this.httpPort = http
        this.ports = { socks, http }
        this.portError = null
        // «Авто» remembers its own port; a chosen one is the setting itself.
        if (fixed === null && this.rec.socksPort !== socks) {
          this.rec.socksPort = socks
          this.save()
        }
        this.changed()
      })()
      this.portsReady = pick
      pick.catch(() => {
        if (this.portsReady === pick) this.portsReady = null
      })
    }
    return this.portsReady
  }

  /**
   * «Авто»: the remembered (or default) port if free, else the next free one.
   * A chosen port: that one or nothing. 127.0.0.1 only.
   */
  private async pickSocksPort(fixed: number | null): Promise<number> {
    const free = this.deps.portFree ?? localPortFree
    if (fixed !== null) {
      if (await free(fixed)) return fixed
      throw new PortBusyError(portBusyText(fixed))
    }
    const start = this.rec.socksPort ?? DEFAULT_SOCKS_PORT
    for (let p = start; p < start + 200 && p < 65536; p++) if (await free(p)) return p
    throw new Error('нет свободного порта для SOCKS5')
  }

  /** No port for the listeners: the chosen one is taken (the settings field says so too), or none is free. */
  private failPorts(e: unknown): void {
    const busy = e instanceof PortBusyError
    this.portError = busy ? e.message : null
    this.latencyMs = null
    this.fail(busy ? e.message : `Нет свободного порта: ${(e as Error).message}`)
  }

  /** 1.1.0: «Порт» changed. With the VPN on the client restarts on the new port; Claude's own port stays. */
  private async applyPort(): Promise<void> {
    this.portError = null
    if (!this.enabled) {
      this.changed()
      return
    }
    this.cancelRetry()
    this.stopProbe()
    this.stopClient()
    this.ports = null
    this.portsReady = null
    this.lastError = null
    this.attempt = 0
    try {
      await this.ensurePorts()
    } catch (e) {
      this.failPorts(e)
      return
    }
    this.startClient()
    // The PAC names the apps port: the system reads it again.
    if (this.pacApplied) await this.applySystemPac()
  }

  /**
   * 1.1.0: for Qclod's own «Просмотр». The VPN on — Claude's local proxy (no
   * listener yet — a dead port, never the computer's own address); off — null.
   */
  localProxyPort(): number | null {
    return this.enabled ? (this.ports?.http ?? DEAD_PORT) : null
  }

  /** The tg://socks link for Telegram Desktop, on the fixed SOCKS5 port. */
  telegramUrl(): string {
    return telegramProxyUrl(this.view().socksPort)
  }

  async disconnect(): Promise<VpnView> {
    const was = this.enabled
    this.enabled = false
    this.cancelRetry()
    this.stopProbe()
    this.stopClient()
    await this.removeSystemPac()
    this.sitesState = 'off'
    this.sitesNote = null
    this.latencyMs = null
    this.retry = null
    this.exit = null
    this.exitChanged = false
    this.portError = null
    this.status = 'off'
    if (was) this.note('Отключено')
    this.changed()
    return this.view()
  }

  /** Quitting Qclod: the client ends and the user's proxy comes back. */
  async dispose(): Promise<void> {
    this.enabled = false
    this.cancelRetry()
    this.stopProbe()
    this.stopWatch()
    this.stopClient()
    await this.removeSystemPac()
    this.pac?.server.close()
    this.pac = null
  }

  private async restartClient(): Promise<void> {
    this.cancelRetry()
    this.stopProbe()
    this.stopClient()
    this.attempt = 0
    this.startClient()
  }

  private startClient(): void {
    const link = this.link()
    if (!link || !this.ports || !this.enabled) return
    this.status = this.wasConnected ? 'reconnecting' : 'connecting'
    this.started = false
    this.probeState = 'none'
    this.changed()

    const binary = this.deps.binaryPath()
    if (!(this.deps.binaryExists ?? existsSync)(binary)) {
      this.fail('Не найден sing-box — переустановите Qclod')
      return
    }
    let child: ClientProcess
    try {
      child = (this.deps.spawnClient ?? nodeSpawnClient)(binary, JSON.stringify(singBoxConfig(link, this.ports)))
    } catch (e) {
      this.fail(`sing-box не запустился: ${(e as Error).message}`)
      return
    }
    this.child = child
    this.rec.clientPid = child.pid ?? null
    this.save()
    this.note(`sing-box запущен: Claude — 127.0.0.1:${this.ports.http}, приложения — 127.0.0.1:${this.ports.socks}`)

    child.onLine((line) => {
      if (this.child !== child) return
      const p = parseLogLine(line)
      if (!p || NOISE.test(p.text)) return
      this.note(`${p.level === 'INFO' ? '' : `${p.level} `}${p.text}`)
      if (/sing-box started/.test(p.text)) this.onStarted()
      if (p.level === 'ERROR' || p.level === 'FATAL' || p.level === 'PANIC') {
        this.lastClientError = { text: p.text, at: this.now() }
        if (p.level !== 'ERROR') {
          this.lastError = friendlyReason(p.text)
          this.deps.log(`VPN: ${p.text.slice(0, 300)}`)
          this.changed()
        }
      }
    })
    child.onExit((code) => {
      if (this.child !== child) return
      this.child = null
      this.started = false
      this.rec.clientPid = null
      this.save()
      this.stopProbe()
      this.latencyMs = null
      this.note(`sing-box завершился (код ${code ?? '—'})`)
      if (!this.enabled) return
      if (!this.lastError) this.lastError = `sing-box завершился (код ${code ?? '—'})`
      if (/не найден sing-box/i.test(this.lastError)) {
        this.status = 'error'
        this.changed()
        return
      }
      // A port taken by someone else: new ports on the next try.
      if (/занят/.test(this.lastError)) {
        this.ports = null
        this.portsReady = null
        this.httpPort = null
      }
      this.status = 'reconnecting'
      this.scheduleRetry(() => {
        if (!this.ports) void this.connect()
        else this.startClient()
      })
    })
  }

  private scheduleRetry(fn: () => void): void {
    const delay = backoffMs(this.attempt++)
    this.retry = { attempt: this.attempt, at: this.now() + delay }
    this.changed()
    this.cancelRetry()
    this.retryTimer = this.setT(() => {
      this.retryTimer = null
      this.retry = null
      if (this.enabled) fn()
    }, delay)
  }

  /** The client listens: the tunnel itself is known only once a request goes through it. */
  private onStarted(): void {
    this.started = true
    void this.probeNow()
  }

  /** One check of the tunnel; its result sets the state; the next one is scheduled. */
  async probeNow(): Promise<void> {
    if (!this.ports || !this.started || !this.enabled) return
    const port = this.ports.http
    this.stopProbe()
    const since = this.now()
    let ms: number | null = null
    try {
      ms = await (this.deps.probe ?? probeThrough)(port)
    } catch {
      ms = null
    }
    if (!this.enabled || !this.started || this.ports?.http !== port) return
    if (ms !== null) {
      const first = this.probeState !== 'ok'
      this.probeState = 'ok'
      this.latencyMs = ms
      this.attempt = 0
      this.retry = null
      this.lastError = null
      this.status = 'connected'
      this.wasConnected = true
      if (first) {
        this.note(`Туннель работает: api.anthropic.com за ${ms} мс`)
        void this.syncSites(false)
        void this.verifyExit()
      }
      this.changed()
      this.probeTimer = this.setT(() => void this.probeNow(), PROBE_EVERY_MS)
      return
    }
    const recent = this.lastClientError && this.lastClientError.at >= since - 1000 ? this.lastClientError.text : null
    const reason = recent ? friendlyReason(recent) : 'Сервер не отвечает — проверьте сеть'
    if (this.probeState !== 'failing' || this.lastError !== reason) this.note(`Проверка не прошла: ${reason}`)
    this.probeState = 'failing'
    this.latencyMs = null
    this.lastError = reason
    // A refused password does not fix itself: an error, still tried now and then (a new link restarts at once).
    this.status = /не принял пароль/.test(reason) ? 'error' : this.wasConnected ? 'reconnecting' : 'connecting'
    const delay = backoffMs(this.attempt++)
    this.retry = { attempt: this.attempt, at: this.now() + delay }
    this.changed()
    this.probeTimer = this.setT(() => void this.probeNow(), delay)
  }

  /** «Проверить»: the delay to api.anthropic.com and the exit address through the tunnel, and Qclod's own address. */
  async check(): Promise<VpnCheck> {
    const at = this.now()
    if (!this.enabled || !this.ports || !this.started) {
      this.lastCheck = { at, anthropicMs: null, tunnelIp: null, directIp: null, error: 'VPN не подключён' }
      this.changed()
      return this.lastCheck
    }
    const port = this.ports.http
    const [ms, tip, dip] = await Promise.allSettled([
      (this.deps.probe ?? probeThrough)(port),
      (this.deps.ipThrough ?? ipThroughProxy)(port),
      (this.deps.ipDirect ?? ipDirect)()
    ])
    const val = <T>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null)
    const anthropicMs = val(ms)
    const tunnelIp = val(tip)
    const directIp = val(dip)
    let error: string | null = null
    if (anthropicMs === null) error = this.lastError ?? 'api.anthropic.com не отвечает через туннель'
    else if (tunnelIp === null) error = 'Не удалось узнать внешний адрес через туннель'
    this.lastCheck = { at, anthropicMs, tunnelIp, directIp, error }
    this.note(
      `Проверка: api.anthropic.com ${anthropicMs ?? '—'} мс, адрес через туннель ${tunnelIp ?? '—'}, без туннеля ${directIp ?? '—'}`
    )
    if (anthropicMs !== null) {
      this.latencyMs = anthropicMs
      if (this.status !== 'connected') void this.probeNow()
      await this.verifyExit()
    }
    this.changed()
    return this.lastCheck
  }

  private fail(reason: string): void {
    this.lastError = reason
    this.status = 'error'
    this.note(`Ошибка: ${reason}`)
    this.deps.log(`VPN: ${reason}`)
    this.changed()
  }

  private stopClient(): void {
    const c = this.child
    this.child = null
    this.started = false
    c?.kill()
    if (this.rec.clientPid !== null) {
      this.rec.clientPid = null
      this.save()
    }
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) this.clearT(this.retryTimer)
    this.retryTimer = null
  }

  private stopProbe(): void {
    if (this.probeTimer !== null) this.clearT(this.probeTimer)
    this.probeTimer = null
  }

  private stopWatch(): void {
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = null
  }

  // ---- the system PAC: «Claude + сайты» ----

  /**
   * Puts the sites in step with the mode. `asked` — the person's own click:
   * it may take the setting back after another program had it.
   */
  private async syncSites(asked: boolean): Promise<void> {
    const want = this.enabled && this.rec.mode === 'sites'
    if (!want) {
      await this.removeSystemPac()
      this.stopWatch()
      this.sitesState = 'off'
      this.sitesNote = null
      this.changed()
      return
    }
    if (this.status !== 'connected' && !this.pacApplied) return // set once the tunnel works
    if (!asked && (this.pacApplied || this.yielded)) return
    this.yielded = false
    const sp = this.deps.systemProxy
    if (!sp) {
      this.sitesState = 'unsupported'
      this.sitesNote = 'Здесь системный прокси не настраивается — через VPN работает только Claude'
      this.changed()
      return
    }
    try {
      const now = await sp.read()
      if (now.foreignPac) {
        this.sitesState = 'blocked'
        this.sitesNote = 'У вас уже настроен системный прокси (другой VPN) — сайты через Qclod VPN недоступны, Claude работает'
        this.note(`Системный прокси: уже стоит чужой PAC (${now.foreignPac}) — сайты не включены, его не трогаем`)
        this.changed()
        return
      }
      this.other = now.other
      await this.applySystemPac()
    } catch (e) {
      this.sitesState = 'unsupported'
      this.sitesNote = 'Система не дала поменять прокси — через VPN работает только Claude'
      this.note(`Системный прокси: ${(e as Error).message}`)
      this.changed()
    }
  }

  private async pacServer(): Promise<number> {
    if (this.pac) return this.pac.port
    const server = createServer((req, res) => {
      if (!req.url?.startsWith(PAC_PATH) || !this.ports) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig', 'Cache-Control': 'no-store' })
      res.end(pacScript(this.rec.sites, this.ports.socks, this.other))
    })
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const a = server.address()
        resolve(typeof a === 'object' && a ? a.port : 0)
      })
    })
    this.pac = { server, port }
    return port
  }

  /** The PAC's address (a new version when its content changed, so the system reads it again). */
  pacUrl(): string | null {
    return this.pac ? `http://127.0.0.1:${this.pac.port}${PAC_PATH}?v=${this.pacVersion}` : null
  }

  private async applySystemPac(): Promise<void> {
    const sp = this.deps.systemProxy
    if (!sp || !this.enabled || this.rec.mode !== 'sites') return
    try {
      await this.pacServer()
      this.pacVersion += 1
      this.rec.savedProxy = await sp.apply(this.pacUrl()!, this.rec.savedProxy)
      this.pacApplied = true
      this.save()
      this.sitesState = 'on'
      this.sitesNote = this.other
        ? `Остальное — как было: через прокси ${describeOther(this.other)} (другой VPN)`
        : null
      this.note(`Сайты через VPN включены (${this.rec.sites.length})${this.other ? `, остальное — через ${describeOther(this.other)}` : ''}`)
      this.startWatch()
      this.changed()
    } catch (e) {
      this.sitesState = 'unsupported'
      this.sitesNote = 'Система не дала поменять прокси — через VPN работает только Claude'
      this.note(`Системный прокси: ${(e as Error).message}`)
      this.deps.log(`VPN: не удалось включить сайты через VPN: ${(e as Error).message}`)
      this.changed()
    }
  }

  private startWatch(): void {
    if (this.watchTimer) return
    this.watchTimer = setInterval(() => void this.watchSystemProxy(), WATCH_EVERY_MS)
    this.watchTimer.unref?.()
  }

  /**
   * Another program changed the system proxy while ours is set: no fight.
   * Ours replaced or removed — we step back (and do not give anything back later);
   * its manual proxy changed under our PAC — the rest now goes to the new one.
   */
  async watchSystemProxy(): Promise<void> {
    const sp = this.deps.systemProxy
    if (!sp || !this.pacApplied) return
    let now
    try {
      now = await sp.read()
    } catch {
      return
    }
    if (!this.pacApplied) return
    if (!now.ours) {
      this.pacApplied = false
      this.yielded = true
      this.rec.savedProxy = null
      this.save()
      this.stopWatch()
      this.sitesState = 'blocked'
      this.sitesNote =
        'Другая программа сменила системный прокси — сайты через Qclod VPN выключены, Claude работает. «Claude + сайты» — включить снова'
      this.note(`Системный прокси сменила другая программа${now.foreignPac ? ` (${now.foreignPac})` : ''} — уступаем`)
      this.changed()
      return
    }
    if (JSON.stringify(now.other) !== JSON.stringify(this.other)) {
      this.other = now.other
      this.note(now.other ? `Другой VPN включил прокси ${describeOther(now.other)} — остальное пойдёт через него` : 'Прокси другого VPN выключен — остальное напрямую')
      await this.applySystemPac()
    }
  }

  private async removeSystemPac(): Promise<void> {
    const sp = this.deps.systemProxy
    this.stopWatch()
    if (!sp || !this.pacApplied) return
    try {
      await sp.restore(this.rec.savedProxy)
      this.rec.savedProxy = null
      this.pacApplied = false
      this.save()
      this.note('Системный прокси возвращён как был')
    } catch (e) {
      this.deps.log(`VPN: не удалось вернуть системный прокси: ${(e as Error).message}`)
    }
  }
}
