// 1.1.0: «Порт» — «Авто» as before, or exactly the port the person chose.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DEFAULT_SOCKS_PORT, isUserPort, parsePortText, portBusyText } from '@shared/vpn'
import { pacScript } from '@main/vpn/pac'
import { sanitizeVpnOptions } from '@main/tabs/sanitize'
import { loadVpnRecord, VPN_FILE } from '@main/vpn/vpnStore'
import { DEAD_PORT, VpnService, type ClientProcess } from '@main/vpn/vpnService'
import type { Registry } from '@main/vpn/systemProxy'
import { windowsProxy } from '@main/vpn/systemProxy'

const LINK = 'hysteria2://s3cret-auth@vpn.example.com:8444/?sni=vpn.example.com#Home'
const STARTED = 'INFO[0000] sing-box started (0.09s)'

type FakeChild = ClientProcess & { config: string; line(l: string): void; exit(c: number): void; killed: boolean }

function memoryRegistry(): Registry & { values: Map<string, string | number> } {
  const values = new Map<string, string | number>()
  return {
    values,
    read: async (n) => values.get(n) ?? null,
    write: async (n, v) => void values.set(n, v),
    remove: async (n) => void values.delete(n),
    notify: async () => undefined
  }
}

function setup(opts: { dir?: string; taken?: Set<number>; freePorts?: number[]; reg?: Registry } = {}) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'qclod-vpnport-'))
  const children: FakeChild[] = []
  const taken = opts.taken ?? new Set<number>()
  const asked: number[] = []
  let next = 40000
  const queue = [...(opts.freePorts ?? [])]
  const svc = new VpnService({
    dir,
    box: { available: () => true, seal: (s) => Buffer.from(s).toString('base64'), open: (s) => Buffer.from(s, 'base64').toString() },
    systemProxy: opts.reg ? windowsProxy(opts.reg) : null,
    binaryPath: () => 'sing-box.exe',
    binaryExists: () => true,
    freePort: async () => queue.shift() ?? next++,
    portFree: async (p) => (asked.push(p), !taken.has(p)),
    probe: async () => 50,
    exitThrough: async () => ({ ip: '203.0.113.7', countryCode: 'DE', country: 'Germany', timezone: 'Europe/Berlin', at: 1 }),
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
    setTimeout: () => ({}),
    clearTimeout: () => undefined
  })
  return { svc, dir, children, taken, asked }
}

const ports = (c: FakeChild): number[] =>
  (JSON.parse(c.config).inbounds as Array<{ listen_port: number }>).map((i) => i.listen_port)

describe('порт VPN: что принимается', () => {
  test('порт — целое от 1024 до 65535', () => {
    expect(isUserPort(1024)).toBe(true)
    expect(isUserPort(65535)).toBe(true)
    for (const bad of [1023, 65536, 0, -1, 1080.5, NaN, '1080', null, undefined]) expect(isUserPort(bad)).toBe(false)
  })

  test('введённый текст: только цифры и только в диапазоне', () => {
    expect(parsePortText(' 1080 ')).toBe(1080)
    expect(parsePortText('65535')).toBe(65535)
    for (const bad of ['', 'abc', '80', '70000', '1080.5', '-1080', '1e4', '0x438', '10 80']) expect(parsePortText(bad)).toBeNull()
  })

  test('IPC: fixedPort — порт или null («Авто»), остальное отбрасывается', () => {
    expect(sanitizeVpnOptions({ fixedPort: 1080 })).toEqual({ fixedPort: 1080 })
    expect(sanitizeVpnOptions({ fixedPort: null })).toEqual({ fixedPort: null })
    for (const bad of [80, 70000, '1080', 1080.5, {}, [1080], true]) expect(sanitizeVpnOptions({ fixedPort: bad })).toEqual({})
    expect(sanitizeVpnOptions({ strict: true })).not.toHaveProperty('fixedPort')
  })

  test('vpn.json: порт вне диапазона или не число читается как «Авто»', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qclod-vpnport-'))
    try {
      expect(loadVpnRecord(dir).fixedPort).toBeNull()
      for (const [stored, read] of [[1080, 1080], [80, null], ['1080', null], [70000, null], [1080.5, null]] as const) {
        writeFileSync(join(dir, VPN_FILE), JSON.stringify({ fixedPort: stored, socksPort: 10810 }))
        const rec = loadVpnRecord(dir)
        expect(rec.fixedPort).toBe(read)
        expect(rec.socksPort).toBe(10810)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('порт VPN: служба', () => {
  const dirs: string[] = []
  const make = (o: Parameters<typeof setup>[0] = {}) => {
    const s = setup(o)
    dirs.push(s.dir)
    return s
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  test('«Авто» — как раньше: запомненный порт, занят — следующий свободный', async () => {
    const { svc, children } = make({ taken: new Set([DEFAULT_SOCKS_PORT]) })
    await svc.setLink(LINK)
    expect(svc.view()).toMatchObject({ fixedPort: null, portError: null, socksPort: DEFAULT_SOCKS_PORT })
    await svc.connect()
    expect(svc.view().socksPort).toBe(DEFAULT_SOCKS_PORT + 1)
    expect(ports(children[0]!)).toEqual([40000, DEFAULT_SOCKS_PORT + 1])
    await svc.dispose()
  })

  test('свой порт свободен: слушаем ровно его, сохраняем, порт «Авто» не затираем', async () => {
    const { svc, dir, children, asked } = make()
    await svc.setLink(LINK)
    expect(svc.setOptions({ fixedPort: 23456 })).toMatchObject({ fixedPort: 23456, socksPort: 23456 })
    await svc.connect()
    expect(asked).toEqual([23456])
    expect(ports(children[0]!)).toEqual([40000, 23456])
    expect(svc.view()).toMatchObject({ socksPort: 23456, portError: null })
    const stored = JSON.parse(readFileSync(join(dir, VPN_FILE), 'utf8'))
    expect(stored.fixedPort).toBe(23456)
    expect(stored.socksPort).toBeNull()
    await svc.dispose()
  })

  test('свой порт занят: подключение не идёт, причина сказана, другой порт не берётся', async () => {
    const { svc, children, asked } = make({ taken: new Set([23456]) })
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456 })
    const view = await svc.connect()
    expect(children).toHaveLength(0)
    expect(asked).toEqual([23456])
    expect(view.status).toBe('error')
    expect(view.lastError).toBe('Порт 23456 занят другой программой. Выберите другой порт или «Авто».')
    expect(view.portError).toBe(portBusyText(23456))
    // Claude does not go around the tunnel while there is none.
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe(`http://127.0.0.1:${DEAD_PORT}`)
    await svc.dispose()
  })

  test('после «занят» другой порт или «Авто» подключают без нового «Подключить»', async () => {
    const { svc, children } = make({ taken: new Set([23456]) })
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456 })
    await svc.connect()
    svc.setOptions({ fixedPort: 23457 })
    await vi.waitFor(() => expect(children).toHaveLength(1))
    expect(ports(children[0]!)[1]).toBe(23457)
    expect(svc.view().portError).toBeNull()
    svc.setOptions({ fixedPort: null })
    await vi.waitFor(() => expect(children).toHaveLength(2))
    expect(ports(children[1]!)[1]).toBe(DEFAULT_SOCKS_PORT)
    expect(svc.view()).toMatchObject({ fixedPort: null, socksPort: DEFAULT_SOCKS_PORT })
    await svc.dispose()
  })

  test('смена порта при подключённом VPN: клиент перезапускается, порт Claude остаётся', async () => {
    const { svc, children } = make()
    await svc.setLink(LINK)
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    const claude = (await svc.claudeEnv())?.['HTTPS_PROXY']
    svc.setOptions({ fixedPort: 23456 })
    await vi.waitFor(() => expect(children).toHaveLength(2))
    expect(children[0]!.killed).toBe(true)
    expect(ports(children[1]!)).toEqual([40000, 23456])
    expect(svc.view().status).toBe('reconnecting')
    expect((await svc.claudeEnv())?.['HTTPS_PROXY']).toBe(claude)
    children[1]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().status).toBe('connected'))
    // The old client's end is not this one's.
    children[0]!.exit(0)
    expect(svc.view().status).toBe('connected')
    await svc.dispose()
  })

  test('тот же порт ещё раз — ничего не перезапускается; без VPN порт только запоминается', async () => {
    const { svc, children } = make()
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456 })
    expect(children).toHaveLength(0)
    await svc.connect()
    svc.setOptions({ fixedPort: 23456 })
    svc.setOptions({ strict: false })
    await Promise.resolve()
    expect(children).toHaveLength(1)
    expect(children[0]!.killed).toBe(false)
    await svc.dispose()
  })

  test('система выдала для Claude тот же порт, что выбран, — берётся другой', async () => {
    const { svc, children } = make({ freePorts: [23456, 23456, 41000] })
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456 })
    await svc.connect()
    expect(ports(children[0]!)).toEqual([41000, 23456])
    await svc.dispose()
  })

  test('sing-box не смог занять выбранный порт: новая попытка говорит причину и останавливается', async () => {
    const s = make()
    const timers: Array<() => void> = []
    // A harness with timers that can be fired: the retry is what re-checks the port.
    const svc = new VpnService({
      ...(s.svc as unknown as { deps: ConstructorParameters<typeof VpnService>[0] }).deps,
      setTimeout: (fn) => (timers.push(fn), fn),
      clearTimeout: () => undefined
    })
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456 })
    await svc.connect()
    const child = s.children.at(-1)!
    s.taken.add(23456)
    child.line('FATAL[0000] start service: start inbound/mixed[apps]: listen tcp 127.0.0.1:23456: bind: address already in use')
    child.exit(1)
    expect(svc.view().status).toBe('reconnecting')
    timers.at(-1)!()
    await vi.waitFor(() => expect(svc.view().status).toBe('error'))
    expect(svc.view().lastError).toBe(portBusyText(23456))
    expect(s.children).toHaveLength(1)
    await svc.dispose()
  })

  test('Telegram и PAC берут выбранный порт', async () => {
    const reg = memoryRegistry()
    const { svc, children } = make({ reg })
    await svc.setLink(LINK)
    svc.setOptions({ fixedPort: 23456, mode: 'sites' })
    expect(svc.telegramUrl()).toBe('tg://socks?server=127.0.0.1&port=23456')
    await svc.connect()
    children[0]!.line(STARTED)
    await vi.waitFor(() => expect(svc.view().sitesState).toBe('on'))
    expect(svc.telegramUrl()).toBe('tg://socks?server=127.0.0.1&port=23456')
    const first = svc.pacUrl()!
    expect(await (await fetch(first)).text()).toBe(pacScript(svc.view().sites, 23456, null))
    // Another port: the PAC gets a new address, so the system reads it again.
    svc.setOptions({ fixedPort: 23457 })
    await vi.waitFor(() => expect(svc.pacUrl()).not.toBe(first))
    expect(await (await fetch(svc.pacUrl()!)).text()).toBe(pacScript(svc.view().sites, 23457, null))
    expect(reg.values.get('AutoConfigURL')).toBe(svc.pacUrl())
    expect(svc.telegramUrl()).toBe('tg://socks?server=127.0.0.1&port=23457')
    await svc.dispose()
  })
})
