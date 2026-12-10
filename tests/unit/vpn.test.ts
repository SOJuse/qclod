// 1.0.1: vpn; 1.0.3: sing-box, modes, another VPN's proxy. All values here are made up.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DEFAULT_SOCKS_PORT, DEFAULT_VPN_SITES, exitVerdictOf, parseSites, telegramProxyUrl, type VpnExit } from '@shared/vpn'
import { parseExitGeo } from '@main/vpn/exitGeo'
import { macEnvLines } from '@main/system/console'
import { linkSecrets, parseHy2Link, serverPorts, singBoxConfig } from '@main/vpn/link'
import { describeOther, pacDecision, pacScript, parseWindowsProxy, PAC_PATH, type OtherProxy } from '@main/vpn/pac'
import { backoffMs, claudeProxyEnv, localeEnv, QUIET_ENV, withProxyEnv } from '@main/vpn/proxyEnv'
import { applyPac, macActiveService, macProxy, restorePac, windowsProxy, type Registry } from '@main/vpn/systemProxy'
import { loadVpnRecord } from '@main/vpn/vpnStore'
import { DEAD_PORT, friendlyReason, parseLogLine, VpnService, type ClientProcess, type VpnDeps } from '@main/vpn/vpnService'
import { sanitizeVpnLink, sanitizeVpnOptions } from '@main/tabs/sanitize'

vi.mock('electron', () => ({}))

const LINK =
  'hysteria2://s3cret-auth@vpn.example.org:8444/?sni=vpn.example.org&obfs=salamander&obfs-password=obf-pass&mport=20000-40000#My%20VPN'

describe('the hysteria2:// link', () => {
  test('auth, host, port, sni, obfs, mport and the name', () => {
    expect(parseHy2Link(LINK)).toEqual({
      auth: 's3cret-auth',
      host: 'vpn.example.org',
      port: 8444,
      hop: '20000-40000',
      sni: 'vpn.example.org',
      insecure: false,
      pinSHA256: null,
      obfs: { type: 'salamander', password: 'obf-pass' },
      name: 'My VPN'
    })
  })

  test('insecure, pinSHA256, hy2:// and a multi-port authority', () => {
    const l = parseHy2Link('hy2://u:p@1.2.3.4:20000-30000?insecure=1&pinSHA256=AB:CD')
    expect(l.auth).toBe('u:p')
    expect(l.port).toBe(20000)
    expect(l.hop).toBe('20000-30000')
    expect(l.insecure).toBe(true)
    expect(l.pinSHA256).toBe('AB:CD')
    expect(l.name).toBeNull()
  })

  test('bad links are refused with a reason that holds no secret', () => {
    for (const bad of ['vless://a@b:1', 'hysteria2://host:1', 'hysteria2://a@h:99999', 'hysteria2://a@h:1?obfs=xor']) {
      let msg = ''
      try {
        parseHy2Link(bad)
      } catch (e) {
        msg = (e as Error).message
      }
      expect(msg).not.toBe('')
      expect(msg).not.toContain('a@')
    }
  })
})

describe('the sing-box config', () => {
  test('mport → server_ports, obfs salamander, sni, two mixed inbounds on 127.0.0.1, no TUN', () => {
    const c = singBoxConfig(parseHy2Link(LINK), { socks: 10808, http: 50123 })
    expect(c).toEqual({
      log: { level: 'info', timestamp: false },
      dns: { servers: [{ type: 'local', tag: 'local' }] },
      inbounds: [
        { type: 'mixed', tag: 'claude', listen: '127.0.0.1', listen_port: 50123 },
        { type: 'mixed', tag: 'apps', listen: '127.0.0.1', listen_port: 10808 }
      ],
      outbounds: [
        {
          type: 'hysteria2',
          tag: 'tunnel',
          server: 'vpn.example.org',
          server_port: 8444,
          server_ports: ['20000:40000'],
          hop_interval: '30s',
          password: 's3cret-auth',
          obfs: { type: 'salamander', password: 'obf-pass' },
          tls: { enabled: true, insecure: false, server_name: 'vpn.example.org' },
          domain_resolver: 'local'
        }
      ],
      route: { auto_detect_interface: true, final: 'tunnel', default_domain_resolver: 'local' }
    })
    expect(JSON.stringify(c)).not.toMatch(/"tun"/)
  })

  test('insecure, no obfs, no hopping, IPv6 host; a multi-port authority', () => {
    const plain = singBoxConfig(parseHy2Link('hysteria2://a@[2001:db8::1]:9000/?insecure=1'), { socks: 1, http: 2 })
    const out = (plain['outbounds'] as Array<Record<string, unknown>>)[0]!
    expect(out['server']).toBe('2001:db8::1')
    expect(out['server_port']).toBe(9000)
    expect(out).not.toHaveProperty('server_ports')
    expect(out).not.toHaveProperty('obfs')
    expect(out['tls']).toEqual({ enabled: true, insecure: true })
    const multi = singBoxConfig(parseHy2Link('hysteria2://a@h.test:8444,20000-40000'), { socks: 1, http: 2 })
    expect((multi['outbounds'] as Array<Record<string, unknown>>)[0]!['server_ports']).toEqual(['8444:8444', '20000:40000'])
  })

  test('server_ports: a single port is a range too (sing-box refuses a bare port)', () => {
    expect(serverPorts('20000-40000')).toEqual(['20000:40000'])
    expect(serverPorts('443,1000-2000')).toEqual(['443:443', '1000:2000'])
  })

  test('the secrets to scrub', () => {
    expect(linkSecrets(parseHy2Link(LINK))).toEqual(['s3cret-auth', 'obf-pass'])
  })
})

describe('sing-box log lines and reasons', () => {
  test('levels and the text, the connection id dropped', () => {
    expect(parseLogLine('ERROR[0001] [3812861228 240ms] connection: open connection to x:443 using outbound/hysteria2[tunnel]: authentication failed, status code: 404')).toEqual({
      level: 'ERROR',
      text: 'connection: open connection to x:443 using outbound/hysteria2[tunnel]: authentication failed, status code: 404'
    })
    expect(parseLogLine('\x1b[36mINFO\x1b[0m[0000] sing-box started (0.09s)')).toEqual({ level: 'INFO', text: 'sing-box started (0.09s)' })
    expect(parseLogLine('   ')).toBeNull()
  })

  test('the reasons in Russian: password, obfs/no answer, port, DNS, binary', () => {
    expect(friendlyReason('authentication failed, status code: 404')).toMatch(/не принял пароль/)
    expect(friendlyReason('open connection to a:443 using outbound/hysteria2[tunnel]: context deadline exceeded')).toMatch(/не отвечает.*obfs/)
    expect(
      friendlyReason('start inbound/mixed[apps]: listen tcp 127.0.0.1:10808: bind: Only one usage of each socket address')
    ).toBe('Порт 127.0.0.1:10808 занят другой программой — Qclod возьмёт другой')
    expect(friendlyReason('lookup vpn.example.org: (exchange4: NXDOMAIN | exchange6: NXDOMAIN)')).toMatch(/DNS/)
    expect(friendlyReason('exec: "sing-box.exe": executable file not found')).toMatch(/Не найден sing-box/)
  })
})

describe('PAC: the listed sites through the tunnel, the rest as before', () => {
  type Find = (u: string, h: string) => string
  const evalPac = (script: string): Find =>
    new Function('dnsDomainIs', 'shExpMatch', `${script}; return FindProxyForURL`)(
      (h: string, s: string) => h.endsWith(s),
      (h: string, p: string) => new RegExp(`^${p.replace(/\./g, '\\.').replace(/\*/g, '.*')}$`).test(h)
    ) as Find

  test('no other proxy: listed (and subdomains) → ours, the rest DIRECT', () => {
    const d = ['claude.ai', 'x.com']
    expect(pacDecision(d, 'API.Claude.ai')).toBe('proxy')
    expect(pacDecision(d, 'notclaude.ai')).toBe('DIRECT')
    const find = evalPac(pacScript(d, 10808))
    expect(find('https://api.claude.ai/', 'api.claude.ai')).toBe('PROXY 127.0.0.1:10808')
    expect(find('https://notclaude.ai/', 'notclaude.ai')).toBe('DIRECT')
  })

  test('another VPN as a system proxy: the rest goes on to it, its bypass list stays DIRECT', () => {
    const other = parseWindowsProxy('127.0.0.1:10809', 'localhost;127.*;10.*;<local>')!
    expect(other).toEqual({ http: '127.0.0.1:10809', https: '127.0.0.1:10809', socks: null, bypass: ['localhost', '127.*', '10.*', '<local>'] })
    const find = evalPac(pacScript(['claude.ai'], 10808, other))
    expect(find('https://claude.ai/', 'claude.ai')).toBe('PROXY 127.0.0.1:10808')
    expect(find('https://example.com/', 'example.com')).toBe('PROXY 127.0.0.1:10809; DIRECT')
    expect(find('http://10.0.0.5/', '10.0.0.5')).toBe('DIRECT')
    expect(find('http://intranet/', 'intranet')).toBe('DIRECT')
    for (const [u, h] of [
      ['https://example.com/', 'example.com'],
      ['http://10.0.0.5/', '10.0.0.5'],
      ['http://intranet/', 'intranet'],
      ['https://claude.ai/', 'claude.ai']
    ] as const) {
      const ts = pacDecision(['claude.ai'], h, u, other)
      expect(find(u, h)).toBe(ts === 'proxy' ? 'PROXY 127.0.0.1:10808' : ts)
    }
  })

  test('per-scheme proxies and SOCKS', () => {
    const o = parseWindowsProxy('http=10.1.1.1:3128;https=10.1.1.1:3129;socks=10.1.1.2:1080', null)!
    expect(o).toMatchObject({ http: '10.1.1.1:3128', https: '10.1.1.1:3129', socks: '10.1.1.2:1080' })
    const find = evalPac(pacScript([], 1, o))
    expect(find('http://a.b/', 'a.b')).toBe('PROXY 10.1.1.1:3128; DIRECT')
    expect(find('https://a.b/', 'a.b')).toBe('PROXY 10.1.1.1:3129; DIRECT')
    const socksOnly: OtherProxy = { http: null, https: null, socks: '127.0.0.1:7891', bypass: [] }
    expect(evalPac(pacScript([], 1, socksOnly))('https://a.b/', 'a.b')).toBe('SOCKS 127.0.0.1:7891; DIRECT')
    expect(parseWindowsProxy('', null)).toBeNull()
    expect(parseWindowsProxy('garbage', null)).toBeNull()
    expect(describeOther(o)).toBe('10.1.1.1:3129, 10.1.1.1:3128, 10.1.1.2:1080')
  })

  test('parseSites strips schemes, *., paths; drops junk and duplicates', () => {
    expect(parseSites('https://Claude.ai/x\n*.x.com, x.com\nnot a domain\n\n.medium.com')).toEqual(['claude.ai', 'x.com', 'medium.com'])
    expect(DEFAULT_VPN_SITES).toContain('anthropic.com')
  })
})

describe('Claude Code env: strictly through our tunnel', () => {
  test('HTTPS_PROXY/HTTP_PROXY at the local port, only localhost excluded', () => {
    const env = claudeProxyEnv(8080)
    expect(env['HTTPS_PROXY']).toBe('http://127.0.0.1:8080')
    expect(env['HTTP_PROXY']).toBe('http://127.0.0.1:8080')
    expect(env['NO_PROXY']).toBe('localhost,127.0.0.1,::1')
  })

  test("Qclod's own proxy vars (another VPN's) never override ours; no proxy — no env", () => {
    const merged = withProxyEnv(
      { PATH: 'p', HTTPS_PROXY: 'http://other:1', Https_Proxy: 'http://other', ALL_PROXY: 'socks5://other:2', no_proxy: '*', SOCKS_PROXY: 'x' },
      claudeProxyEnv(1)
    )!
    expect(merged['PATH']).toBe('p')
    expect(merged['Https_Proxy']).toBeUndefined()
    expect(merged['ALL_PROXY']).toBeUndefined()
    expect(merged['SOCKS_PROXY']).toBeUndefined()
    expect(merged['HTTPS_PROXY']).toBe('http://127.0.0.1:1')
    expect(merged['no_proxy']).toBe('localhost,127.0.0.1,::1')
    expect(withProxyEnv({ PATH: 'p' }, null)).toBeUndefined()
  })

  test('back-off 2/5/15/30 s, then 30', () => {
    expect([0, 1, 2, 3, 4, 9].map(backoffMs)).toEqual([2000, 5000, 15000, 30000, 30000, 30000])
  })
})

function fakeRegistry(init: Record<string, string | number> = {}): Registry & { values: Map<string, string | number>; writes: string[] } {
  const values = new Map(Object.entries(init))
  const writes: string[] = []
  return {
    values,
    writes,
    read: async (n) => values.get(n) ?? null,
    write: async (n, v) => {
      writes.push(n)
      values.set(n, v)
    },
    remove: async (n) => void values.delete(n),
    notify: async () => undefined
  }
}

describe('Windows system proxy: save and give back', () => {
  const OURS = `http://127.0.0.1:5555${PAC_PATH}?v=1`

  test('the user own PAC is saved and given back', async () => {
    const reg = fakeRegistry({ AutoConfigURL: 'http://corp/proxy.pac', ProxyEnable: 0 })
    const saved = await applyPac(reg, OURS, null)
    expect(saved).toEqual({ autoConfigUrl: 'http://corp/proxy.pac', proxyEnable: 0 })
    expect(reg.values.get('AutoConfigURL')).toBe(OURS)
    expect(await restorePac(reg, saved)).toBe(true)
    expect(reg.values.get('AutoConfigURL')).toBe('http://corp/proxy.pac')
  })

  test("another VPN's manual proxy: only AutoConfigURL is written, ProxyEnable/ProxyServer stay exactly", async () => {
    const reg = fakeRegistry({ ProxyEnable: 1, ProxyServer: '127.0.0.1:10809', ProxyOverride: '<local>' })
    const sp = windowsProxy(reg)
    expect(await sp.read()).toEqual({
      ours: false,
      foreignPac: null,
      other: { http: '127.0.0.1:10809', https: '127.0.0.1:10809', socks: null, bypass: ['<local>'] }
    })
    const saved = await sp.apply(OURS, null)
    expect(reg.writes).toEqual(['AutoConfigURL'])
    expect((await sp.read()).ours).toBe(true)
    expect(await sp.restore(saved)).toBe(true)
    expect([...reg.values.entries()]).toEqual([
      ['ProxyEnable', 1],
      ['ProxyServer', '127.0.0.1:10809'],
      ['ProxyOverride', '<local>']
    ])
  })

  test('a disabled manual proxy counts as none; a foreign PAC is seen', async () => {
    expect((await windowsProxy(fakeRegistry({ ProxyEnable: 0, ProxyServer: '1.2.3.4:80' })).read()).other).toBeNull()
    expect((await windowsProxy(fakeRegistry({ AutoConfigURL: 'http://127.0.0.1:9090/pac' })).read()).foreignPac).toBe(
      'http://127.0.0.1:9090/pac'
    )
  })

  test('a leftover of ours is not saved as the user own; someone else PAC is left alone', async () => {
    const reg = fakeRegistry({ AutoConfigURL: OURS })
    expect((await applyPac(reg, OURS, null)).autoConfigUrl).toBeNull()
    const prev = { autoConfigUrl: 'http://corp/p.pac', proxyEnable: null }
    expect(await applyPac(reg, OURS, prev)).toEqual(prev)
    const other = fakeRegistry({ AutoConfigURL: 'http://other/p.pac' })
    expect(await restorePac(other, { autoConfigUrl: null, proxyEnable: null })).toBe(false)
    expect(other.values.get('AutoConfigURL')).toBe('http://other/p.pac')
  })
})

describe('macOS system proxy (networksetup)', () => {
  function fakeMac(state: { url: string | null; enabled: boolean; web?: string }) {
    const calls: string[][] = []
    const exec = async (cmd: string, args: string[]): Promise<string> => {
      calls.push([cmd, ...args])
      if (cmd === '/sbin/route') return '   route to: default\n  gateway: 192.168.1.1\n  interface: en0\n'
      const [op] = args
      if (op === '-listnetworkserviceorder')
        return 'An asterisk (*) denotes...\n(1) Thunderbolt Bridge\n(Hardware Port: Thunderbolt Bridge, Device: bridge0)\n\n(2) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n'
      if (op === '-getautoproxyurl') return `URL: ${state.url ?? '(null)'}\nEnabled: ${state.enabled ? 'Yes' : 'No'}\n`
      if (op === '-getwebproxy' || op === '-getsecurewebproxy')
        return state.web ? `Enabled: Yes\nServer: ${state.web.split(':')[0]}\nPort: ${state.web.split(':')[1]}\n` : 'Enabled: No\nServer: \nPort: 0\n'
      if (op === '-getsocksfirewallproxy') return 'Enabled: No\n'
      if (op === '-getproxybypassdomains') return "There aren't any bypass domains set on Wi-Fi.\n"
      if (op === '-setautoproxyurl') {
        state.url = args[2]!
        state.enabled = true
      }
      if (op === '-setautoproxystate') state.enabled = args[2] === 'on'
      return ''
    }
    return { exec, calls, state }
  }

  test('the service of the default route; our PAC on and back off', async () => {
    const m = fakeMac({ url: null, enabled: false, web: '127.0.0.1:7890' })
    expect(await macActiveService(m.exec)).toBe('Wi-Fi')
    const sp = macProxy(m.exec)
    const before = await sp.read()
    expect(before).toMatchObject({ ours: false, foreignPac: null, other: { http: '127.0.0.1:7890', https: '127.0.0.1:7890' } })
    const saved = await sp.apply(`http://127.0.0.1:5${PAC_PATH}?v=1`, null)
    expect(saved).toEqual({ autoConfigUrl: null, proxyEnable: null, service: 'Wi-Fi' })
    expect((await sp.read()).ours).toBe(true)
    expect(await sp.restore(saved)).toBe(true)
    expect(m.state.enabled).toBe(false)
    expect(m.calls.some((c) => c[1] === '-setwebproxy' || c[1] === '-setwebproxystate')).toBe(false)
  })

  test('a foreign PAC is seen and not restored over', async () => {
    const m = fakeMac({ url: 'http://127.0.0.1:33210/pac', enabled: true })
    const sp = macProxy(m.exec)
    expect((await sp.read()).foreignPac).toBe('http://127.0.0.1:33210/pac')
    expect(await sp.restore({ autoConfigUrl: null, proxyEnable: null, service: 'Wi-Fi' })).toBe(false)
    expect(m.state).toMatchObject({ url: 'http://127.0.0.1:33210/pac', enabled: true })
  })
})

describe('sanitize', () => {
  test('link: a string up to 4096', () => {
    expect(sanitizeVpnLink('x')).toBe('x')
    expect(sanitizeVpnLink(5)).toBeNull()
    expect(sanitizeVpnLink('a'.repeat(5000))).toBeNull()
  })
  test('options: known fields only, the mode one of two', () => {
    expect(sanitizeVpnOptions({ autoConnect: false, sites: 'a.com\nb', evil: 1, mode: 'sites' })).toEqual({
      autoConnect: false,
      sites: ['a.com'],
      mode: 'sites'
    })
    expect(sanitizeVpnOptions({ mode: 'all' })).toEqual({})
    expect(sanitizeVpnOptions({ sites: ['a.com', 'b.org'] })).toEqual({ sites: ['a.com', 'b.org'] })
    expect(sanitizeVpnOptions({ sites: 'defaults' })).toEqual({ sites: 'defaults' })
    expect(sanitizeVpnOptions(null)).toEqual({})
  })
})

type FakeChild = ClientProcess & { config: string; line(l: string): void; exit(c: number): void; killed: boolean }

function setup(
  opts: {
    reg?: Registry
    systemProxy?: VpnDeps['systemProxy']
    freePort?: () => Promise<number>
    portFree?: (p: number) => Promise<boolean>
    binaryExists?: boolean
    dir?: string
    exit?: () => Promise<VpnExit>
  } = {}
) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'qclod-vpn-'))
  const children: FakeChild[] = []
  const timers: Array<{ fn: () => void; ms: number; dead: boolean }> = []
  const reg = (opts.reg ?? fakeRegistry()) as ReturnType<typeof fakeRegistry>
  let port = 40000
  const probe = { ms: 77 as number | null }
  const svc = new VpnService({
    dir,
    box: { available: () => true, seal: (s) => Buffer.from(s).toString('base64'), open: (s) => Buffer.from(s, 'base64').toString() },
    systemProxy: opts.systemProxy === undefined ? windowsProxy(reg) : opts.systemProxy,
    binaryPath: () => 'sing-box.exe',
    binaryExists: () => opts.binaryExists ?? true,
    freePort: opts.freePort ?? (async () => port++),
    portFree: opts.portFree ?? (async () => true),
    probe: async () => {
      if (probe.ms === null) throw new Error('timeout')
      return probe.ms
    },
    ipThrough: async () => '203.0.113.7',
    ipDirect: async () => '198.51.100.2',
    exitThrough: opts.exit ?? (async () => ({ ip: '203.0.113.7', countryCode: 'DE', country: 'Germany', timezone: 'Europe/Berlin', at: 1 })),
    spawnClient: (_bin, config) => {
      const lines: Array<(l: string) => void> = []
      const exits: Array<(c: number | null) => void> = []
      const c: FakeChild = {
        pid: 1234,
        config,
        killed: false,
        onLine: (cb) => void lines.push(cb),
        onExit: (cb) => void exits.push(cb),
        kill: () => {
          c.killed = true
        },
        line: (l) => lines.forEach((cb) => cb(l)),
        exit: (code) => exits.forEach((cb) => cb(code))
      }
      children.push(c)
      return c
    },
    onChange: () => undefined,
    log: () => undefined,
    setTimeout: (fn, ms) => {
      const t = { fn, ms, dead: false }
      timers.push(t)
      return t
    },
    clearTimeout: (t) => {
      if (t) (t as { dead: boolean }).dead = true
    }
  })
  return { svc, dir, children, timers, reg, probe }
}

const STARTED = 'INFO[0000] sing-box started (0.09s)'
const live = (timers: Array<{ ms: number; dead: boolean }>) => timers.filter((t) => !t.dead).map((t) => t.ms)

describe('VpnService', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const make = (o: Parameters<typeof setup>[0] = {}) => {
    const s = setup(o)
    dirs.push(s.dir)
    return s
  }

  test('connect → config on stdin only → started → probe → connected; «Только Claude» sets no PAC', async () => {
    const { svc, dir, children, reg } = make()
    await svc.setLink(LINK)
    expect(await svc.claudeEnv()).toBeNull()
    await svc.connect()
    expect(svc.view()).toMatchObject({ status: 'connecting', mode: 'claude', sitesState: 'off' })
    // The secrets go to the client's stdin; nothing of the config is on disk.
    const cfg = JSON.parse(children[0]!.config)
    expect(cfg.outbounds[0].password).toBe('s3cret-auth')
    expect(cfg.inbounds.map((i: { listen_port: number }) => i.listen_port)).toEqual([40000, DEFAULT_SOCKS_PORT])
    expect(readdirSync(dir).filter((f) => f !== 'vpn.json')).toEqual([])
    // Claude waits at the local proxy even before the tunnel is up (fail-closed).
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe('http://127.0.0.1:40000')
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    expect(svc.view().latencyMs).toBe(77)
    expect(reg.values.has('AutoConfigURL')).toBe(false)
    // The window and the journal never see the secrets.
    children[0]!.line('ERROR[0003] [1 1ms] some error mentioning s3cret-auth and obf-pass')
    const journal = svc.journalLines().join('\n')
    expect(journal).toContain('Туннель работает')
    expect(journal).not.toContain('s3cret-auth')
    expect(journal).not.toContain('obf-pass')
    expect(JSON.stringify(svc.view())).not.toMatch(/s3cret|obf-pass/)
    expect(JSON.stringify(loadVpnRecord(dir))).not.toContain('s3cret-auth')

    await svc.disconnect()
    expect(children[0]!.killed).toBe(true)
    expect(svc.view().status).toBe('off')
    expect(await svc.claudeEnv()).toBeNull()
    await svc.dispose()
  })

  test('per-request connection lines stay out of the journal; it keeps the last 200', async () => {
    const { svc, children } = make()
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line('INFO[0002] [1573580844 0ms] inbound/mixed[claude]: inbound connection to api.anthropic.com:443')
    children[0]!.line('INFO[0002] [1573580844 1ms] outbound/hysteria2[tunnel]: outbound connection to api.anthropic.com:443')
    // A stream the server closed in the normal way is no error worth a line (seen live).
    children[0]!.line('ERROR[0001] [1 1ms] connection: connection upload closed: stream 4 canceled by remote with error code 0')
    expect(svc.journalLines().join('\n')).not.toContain('api.anthropic.com:443')
    expect(svc.journalLines().join('\n')).not.toContain('canceled by remote')
    for (let i = 0; i < 300; i++) children[0]!.line(`WARN[0001] line ${i}`)
    const lines = svc.journalLines()
    expect(lines).toHaveLength(200)
    expect(lines.at(-1)).toMatch(/WARN line 299$/)
    await svc.dispose()
  })

  test('«Claude + сайты»: our PAC after the tunnel works, the rest DIRECT; back to «Только Claude» gives it back', async () => {
    const { svc, children, reg } = make()
    await svc.setLink(LINK)
    svc.setOptions({ mode: 'sites' })
    await svc.connect()
    expect(reg.values.has('AutoConfigURL')).toBe(false) // not before the tunnel works
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('on'))
    expect(String(reg.values.get('AutoConfigURL'))).toContain(PAC_PATH)
    // The PAC sends the sites to the fixed port for apps, the rest DIRECT.
    const res = await fetch(String(reg.values.get('AutoConfigURL')))
    const script = await res.text()
    expect(script).toContain(`PROXY 127.0.0.1:${DEFAULT_SOCKS_PORT}`)
    expect(script).toContain('return "DIRECT"')
    svc.setOptions({ mode: 'claude' })
    await vi.waitFor(() => expect(reg.values.has('AutoConfigURL')).toBe(false))
    expect(svc.view().sitesState).toBe('off')
    await svc.dispose()
  })

  test("another VPN's manual proxy: the PAC chains to it; disconnect leaves its settings exactly", async () => {
    const reg = fakeRegistry({ ProxyEnable: 1, ProxyServer: '127.0.0.1:10809', ProxyOverride: '<local>' })
    const { svc, children } = make({ reg })
    await svc.setLink(LINK)
    svc.setOptions({ mode: 'sites' })
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('on'))
    expect(svc.view().sitesNote).toContain('127.0.0.1:10809')
    const script = await (await fetch(String(reg.values.get('AutoConfigURL')))).text()
    expect(script).toContain('PROXY 127.0.0.1:10809; DIRECT')
    await svc.disconnect()
    expect([...reg.values.entries()]).toEqual([
      ['ProxyEnable', 1],
      ['ProxyServer', '127.0.0.1:10809'],
      ['ProxyOverride', '<local>']
    ])
    await svc.dispose()
  })

  test('a foreign PAC: the sites are not turned on, it is left alone, Claude still works', async () => {
    const reg = fakeRegistry({ AutoConfigURL: 'http://127.0.0.1:33210/their.pac' })
    const { svc, children } = make({ reg })
    await svc.setLink(LINK)
    svc.setOptions({ mode: 'sites' })
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('blocked'))
    expect(svc.view().sitesNote).toMatch(/уже настроен системный прокси.*Claude работает/)
    expect(svc.view().status).toBe('connected')
    expect(reg.writes).toEqual([])
    await svc.disconnect()
    expect(reg.values.get('AutoConfigURL')).toBe('http://127.0.0.1:33210/their.pac')
    await svc.dispose()
  })

  test('another program changes the proxy under ours: no fight — we step back and never write again', async () => {
    const { svc, children, reg } = make()
    await svc.setLink(LINK)
    svc.setOptions({ mode: 'sites' })
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('on'))
    // Its manual proxy appears: the rest follows it (our own value rewritten once).
    reg.values.set('ProxyEnable', 1)
    reg.values.set('ProxyServer', '127.0.0.1:7890')
    await svc.watchSystemProxy()
    expect(svc.view().sitesNote).toContain('127.0.0.1:7890')
    // Its PAC replaces ours.
    reg.values.set('AutoConfigURL', 'http://127.0.0.1:33210/their.pac')
    const writes = reg.writes.length
    await svc.watchSystemProxy()
    expect(svc.view().sitesState).toBe('blocked')
    for (let i = 0; i < 5; i++) await svc.watchSystemProxy()
    // A reconnect does not take it back either.
    children[0]!.exit(1)
    expect(reg.writes.length).toBe(writes)
    await svc.disconnect()
    expect(reg.values.get('AutoConfigURL')).toBe('http://127.0.0.1:33210/their.pac')
    expect(reg.values.get('ProxyServer')).toBe('127.0.0.1:7890')
    await svc.dispose()
  })

  test('no system proxy here: «Claude + сайты» says so, Claude works', async () => {
    const { svc, children } = make({ systemProxy: null })
    await svc.setLink(LINK)
    svc.setOptions({ mode: 'sites' })
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('unsupported'))
    expect(svc.view().status).toBe('connected')
    await svc.dispose()
  })

  test('a fall restarts with back-off, keeping the same proxy port; the try is visible', async () => {
    const { svc, children, timers } = make()
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    children[0]!.exit(1)
    expect(svc.view().status).toBe('reconnecting')
    expect(svc.view().retry?.attempt).toBe(1)
    const retry = timers.filter((t) => t.ms === 2000 && !t.dead)
    expect(retry).toHaveLength(1)
    retry[0]!.fn()
    expect(children).toHaveLength(2)
    expect(svc.view().status).toBe('reconnecting')
    children[1]!.exit(1)
    expect(live(timers)).toContain(5000)
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe('http://127.0.0.1:40000')
    await svc.dispose()
  })

  test('the tunnel stops answering: reconnecting with the reason, back to connected when it answers', async () => {
    const { svc, children, timers, probe } = make()
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    probe.ms = null
    children[0]!.line('ERROR[0016] [1 15.3s] connection: open connection to api.anthropic.com:443 using outbound/hysteria2[tunnel]: context deadline exceeded')
    await svc.probeNow()
    expect(svc.view().status).toBe('reconnecting')
    expect(svc.view().lastError).toMatch(/не отвечает/)
    expect(live(timers)).toContain(2000)
    probe.ms = 120
    await svc.probeNow()
    expect(svc.view()).toMatchObject({ status: 'connected', latencyMs: 120, lastError: null, retry: null })
    await svc.dispose()
  })

  test('a refused password is an error in words (still retried slowly)', async () => {
    const { svc, children, probe } = make()
    probe.ms = null
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    children[0]!.line('ERROR[0001] [1 240ms] connection: open connection to api.anthropic.com:443 using outbound/hysteria2[tunnel]: authentication failed, status code: 404')
    await svc.probeNow()
    expect(svc.view().status).toBe('error')
    expect(svc.view().lastError).toBe('Сервер не принял пароль — проверьте ссылку')
    await svc.dispose()
  })

  test('the binary is missing: an error in words, no restart loop', async () => {
    const { svc, children, timers } = make({ binaryExists: false })
    await svc.setLink(LINK)
    await svc.connect()
    expect(children).toHaveLength(0)
    expect(svc.view()).toMatchObject({ status: 'error', lastError: 'Не найден sing-box — переустановите Qclod' })
    expect(live(timers)).toEqual([])
    // Claude still does not go around: the dead-or-ours proxy.
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    await svc.dispose()
  })

  test('«Проверить»: anthropic delay, the exit address through the tunnel and without it', async () => {
    const { svc, children } = make()
    await svc.setLink(LINK)
    expect((await svc.check()).error).toBe('VPN не подключён')
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    const c = await svc.check()
    expect(c).toMatchObject({ anthropicMs: 77, tunnelIp: '203.0.113.7', directIp: '198.51.100.2', error: null })
    expect(svc.view().check).toEqual(c)
    expect(svc.journalLines().join('\n')).toContain('адрес через туннель 203.0.113.7')
    await svc.dispose()
  })

  test('startup: our leftover PAC goes; auto-connect only with a link', async () => {
    const { svc, reg, children } = make()
    reg.values.set('AutoConfigURL', `http://127.0.0.1:1${PAC_PATH}`)
    await svc.startup()
    expect(reg.values.has('AutoConfigURL')).toBe(false)
    expect(children).toHaveLength(0)
    await svc.setLink(LINK)
    await svc.startup()
    expect(children).toHaveLength(1)
    await svc.dispose()
  })

  test('connect without a link is an error in words; the mode is kept in vpn.json', async () => {
    const { svc, dir } = make()
    await svc.connect()
    expect(svc.view().status).toBe('error')
    expect(svc.view().lastError).toMatch(/ссылк/i)
    expect(svc.view().mode).toBe('claude')
    svc.setOptions({ mode: 'sites' })
    expect(loadVpnRecord(dir).mode).toBe('sites')
  })
})

describe('Telegram: a fixed SOCKS5 port', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  test('the default port, the tg:// link, Telegram sites in the presets', async () => {
    const { svc, dir } = setup({ systemProxy: null })
    dirs.push(dir)
    await svc.setLink(LINK)
    expect(svc.view().socksPort).toBe(DEFAULT_SOCKS_PORT)
    await svc.connect()
    expect(svc.view().socksPort).toBe(10808)
    expect(svc.telegramUrl()).toBe('tg://socks?server=127.0.0.1&port=10808')
    expect(telegramProxyUrl(12345)).toBe('tg://socks?server=127.0.0.1&port=12345')
    for (const d of ['telegram.org', 't.me', 'telegram.me', 'web.telegram.org']) expect(DEFAULT_VPN_SITES).toContain(d)
    expect(JSON.parse(readFileSync(join(dir, 'vpn.json'), 'utf8')).socksPort).toBe(10808)
    await svc.dispose()
  })

  test('a taken port gives the next free one, and it is remembered across runs', async () => {
    const taken = new Set([10808, 10809])
    const a = setup({ systemProxy: null, portFree: async (p) => !taken.has(p) })
    dirs.push(a.dir)
    await a.svc.setLink(LINK)
    await a.svc.connect()
    expect(a.svc.view().socksPort).toBe(10810)
    await a.svc.dispose()
    const asked: number[] = []
    const b = setup({ systemProxy: null, dir: a.dir, portFree: async (p) => (asked.push(p), true) })
    expect(b.svc.view().socksPort).toBe(10810)
    await b.svc.connect()
    expect(asked[0]).toBe(10810)
    await b.svc.dispose()
  })

  test('both listeners on 127.0.0.1 only; the saved list can take the presets back', async () => {
    const { svc, dir } = setup({ systemProxy: null })
    dirs.push(dir)
    await svc.setLink(LINK)
    svc.setOptions({ sites: ['example.com'] })
    expect(svc.view().sites).not.toContain('t.me')
    expect(svc.setOptions({ sites: 'defaults' }).sites).toContain('web.telegram.org')
    const cfg = singBoxConfig(parseHy2Link(LINK), { socks: 10808, http: 1 })
    expect((cfg['inbounds'] as Array<{ listen: string }>).every((i) => i.listen === '127.0.0.1')).toBe(true)
    await svc.dispose()
  })
})

describe('VpnService never lets Claude go around the tunnel', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  test('a bind error drops the ports — claudeEnv picks new ones, never null', async () => {
    let port = 50000
    const s = setup({ systemProxy: null, freePort: async () => port++ })
    dirs.push(s.dir)
    await s.svc.setLink(LINK)
    await s.svc.connect()
    s.children[0]!.line('FATAL[0000] start service: start inbound: start inbound/mixed[claude]: listen tcp 127.0.0.1:50000: bind: Only one usage of each socket address')
    s.children[0]!.exit(1)
    expect(s.svc.view().lastError).toMatch(/занят/)
    const env = await s.svc.claudeEnv()
    expect(env).not.toBeNull()
    expect(env!['HTTPS_PROXY']).toBe('http://127.0.0.1:50001')
    await s.svc.dispose()
  })

  test('no port at all — a dead local proxy, not none', async () => {
    const s = setup({
      systemProxy: null,
      freePort: async () => {
        throw new Error('no ports')
      }
    })
    dirs.push(s.dir)
    await s.svc.setLink(LINK)
    await s.svc.connect()
    expect(s.svc.view().status).toBe('error')
    expect((await s.svc.claudeEnv())?.['HTTPS_PROXY']).toBe(`http://127.0.0.1:${DEAD_PORT}`)
    await s.svc.dispose()
  })
})


describe('Защита аккаунта: the exit as geo services see it', () => {
  test('ipwho.is: timezone is an object; ipapi.co: country_name; ipinfo.io: country is the code', () => {
    expect(parseExitGeo('{"success":true,"ip":"203.0.113.7","country":"Germany","country_code":"DE","timezone":{"id":"Europe/Berlin"}}', 5)).toEqual({
      ip: '203.0.113.7', countryCode: 'DE', country: 'Germany', timezone: 'Europe/Berlin', at: 5
    })
    expect(parseExitGeo('{"ip":"198.51.100.9","country":"NL","country_name":"Netherlands","country_code":"NL","timezone":"Europe/Amsterdam"}', 1)).toMatchObject({
      countryCode: 'NL', country: 'Netherlands', timezone: 'Europe/Amsterdam'
    })
    expect(parseExitGeo('{"ip":"192.0.2.1","country":"US","timezone":"America/New_York"}', 1)).toMatchObject({ countryCode: 'US', country: 'US' })
  })

  test('not an answer: a failure, no IP, no two-letter country, garbage; a bad zone is dropped', () => {
    expect(parseExitGeo('{"success":false,"message":"rate limit"}', 1)).toBeNull()
    expect(parseExitGeo('{"error":true,"reason":"RateLimited"}', 1)).toBeNull()
    expect(parseExitGeo('{"country_code":"DE"}', 1)).toBeNull()
    expect(parseExitGeo('{"ip":"1.2.3.4","country_code":"ZZ"}', 1)).toBeNull()
    expect(parseExitGeo('<html>', 1)).toBeNull()
    expect(parseExitGeo('{"ip":"1.2.3.4","country_code":"de","timezone":"; rm -rf /"}', 1)).toMatchObject({ countryCode: 'DE', timezone: null })
  })

  test('the verdict: an unsupported region is blocked, a served one ok, nothing — unknown', () => {
    expect(exitVerdictOf({ countryCode: 'RU' })).toBe('blocked')
    expect(exitVerdictOf({ countryCode: 'HK' })).toBe('blocked')
    expect(exitVerdictOf({ countryCode: 'DE' })).toBe('ok')
    expect(exitVerdictOf(null)).toBe('unknown')
  })

  test('the zone and an English locale; the quiet env turns telemetry off', () => {
    expect(localeEnv('Europe/Berlin')).toEqual({ LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'Europe/Berlin' })
    expect(localeEnv(null)).not.toHaveProperty('TZ')
    expect(QUIET_ENV).toEqual({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' })
  })

  test('a Mac Terminal script clears the shell proxy and exports ours, quoted', () => {
    const lines = macEnvLines({ HTTPS_PROXY: 'http://127.0.0.1:1', TZ: "Europe/Ber'lin", 'BAD NAME': 'x' })
    expect(lines[0]).toMatch(/^unset .*HTTPS_PROXY.*all_proxy/)
    expect(lines).toContain("export HTTPS_PROXY='http://127.0.0.1:1'")
    expect(lines).toContain("export TZ='Europe/Ber'\\''lin'")
    expect(lines.join('\n')).not.toContain('BAD NAME')
    expect(macEnvLines(null)).toEqual([])
  })
})

describe('Защита аккаунта: VpnService', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const make = (o: Parameters<typeof setup>[0] = {}) => {
    const s = setup(o)
    dirs.push(s.dir)
    return s
  }

  test('off by default: no VPN — no env, nothing refused', async () => {
    const { svc } = make()
    expect(svc.view()).toMatchObject({ strict: false, alignLocale: true, exit: null, exitVerdict: 'unknown', guard: null })
    expect(await svc.claudeEnv()).toBeNull()
    expect(svc.guardReason()).toBeNull()
    await svc.dispose()
  })

  test('strict: no link / VPN off — refused with a reason, and the env is a dead proxy, never none', async () => {
    const { svc } = make()
    svc.setOptions({ strict: true })
    expect(svc.guardReason()).toMatch(/не настроен/)
    await svc.setLink(LINK)
    expect(svc.guardReason()).toMatch(/выключен/)
    const env = await svc.claudeEnv()
    expect(env?.['HTTPS_PROXY']).toBe(`http://127.0.0.1:${DEAD_PORT}`)
    expect(env?.['DISABLE_TELEMETRY']).toBe('1')
    expect(svc.view().guard).toMatch(/выключен/)
    await svc.dispose()
  })

  test('connected: the exit is checked through the tunnel; Claude gets its zone; strict adds the quiet env', async () => {
    const { svc, children, dir } = make()
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().exit?.countryCode).toBe('DE'))
    expect(svc.view()).toMatchObject({ exitVerdict: 'ok', exitChanged: false, guard: null })
    let env = await svc.claudeEnv()
    expect(env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:40000', TZ: 'Europe/Berlin', LANG: 'en_US.UTF-8' })
    expect(env).not.toHaveProperty('DISABLE_TELEMETRY')
    svc.setOptions({ strict: true })
    env = await svc.claudeEnv()
    expect(env).toMatchObject({ DISABLE_TELEMETRY: '1', TZ: 'Europe/Berlin' })
    svc.setOptions({ alignLocale: false })
    expect(await svc.claudeEnv()).not.toHaveProperty('TZ')
    expect(loadVpnRecord(dir)).toMatchObject({ strict: true, alignLocale: false, lastExit: { countryCode: 'DE' } })
    expect(svc.journalLines().join('\n')).toContain('Выход: 203.0.113.7 · Germany (DE) · Europe/Berlin')
    await svc.dispose()
  })

  test('an exit in an unsupported region: a warning; strict refuses and points Claude at a dead proxy', async () => {
    const { svc, children } = make({ exit: async () => ({ ip: '192.0.2.9', countryCode: 'RU', country: 'Russia', timezone: 'Europe/Moscow', at: 1 }) })
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().exitVerdict).toBe('blocked'))
    expect(svc.guardReason()).toBeNull()
    expect(svc.journalLines().join('\n')).toMatch(/не обслуживает.*риск бана/)
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe('http://127.0.0.1:40000')
    svc.setOptions({ strict: true })
    expect(svc.guardReason()).toMatch(/Russia \(RU\)/)
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe(`http://127.0.0.1:${DEAD_PORT}`)
    await svc.dispose()
  })

  test('a jump to another country since last time is noted', async () => {
    const first = make()
    await first.svc.setLink(LINK)
    await first.svc.connect()
    first.children[0]!.line(STARTED)
    await vi.waitFor(() => expect(first.svc.view().exit?.countryCode).toBe('DE'))
    await first.svc.dispose()
    const second = make({ dir: first.dir, exit: async () => ({ ip: '192.0.2.10', countryCode: 'NL', country: 'Netherlands', timezone: 'Europe/Amsterdam', at: 2 }) })
    await second.svc.connect()
    second.children[0]!.line(STARTED)
    await vi.waitFor(() => expect(second.svc.view().exitChanged).toBe(true))
    expect(second.svc.journalLines().join('\n')).toMatch(/было DE, стало NL/)
    await second.svc.dispose()
  })

  test('geo services silent: the exit stays unknown, a line in the journal, strict does not refuse for it', async () => {
    const { svc, children } = make({ exit: async () => Promise.reject(new Error('down')) })
    svc.setOptions({ strict: true })
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.journalLines().join('\n')).toMatch(/геосервисы не ответили/))
    expect(svc.view().exitVerdict).toBe('unknown')
    expect(svc.guardReason()).toBeNull()
    await svc.dispose()
  })
})
