// 1.0.1: vpn — the service made with Electron's pieces, and what the window may ask of it.
// 1.0.3: sing-box instead of the hysteria client; «Проверить», the journal, a link from the clipboard.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { app, clipboard, ipcMain, shell } from 'electron'
import { CHANNELS } from '../../shared/channels'
import type { SecretBox } from '../ssh/secretBox'
import { sanitizeVpnLink, sanitizeVpnOptions } from '../tabs/sanitize'
import { macProxy, nodeExec, windowsProxy, windowsRegistry, type Registry } from './systemProxy'
import { VpnService, type ClientProcess } from './vpnService'

const BINARY = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box'
/** Clients of ours an orphan pid may belong to (1.0.1–1.0.2 ran hysteria). */
const OURS = process.platform === 'win32' ? ['sing-box.exe', 'hysteria.exe'] : ['sing-box', 'hysteria']

export function singBoxPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'sing-box', BINARY)
    : join(app.getAppPath(), 'build', 'vendor', 'sing-box', BINARY)
}

/** Ends `pid` only if it is our client (a reused pid of someone else's stays). */
function killOrphan(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => {
        const image = /^"([^"]+)"/.exec(String(out).trim())?.[1]?.toLowerCase()
        if (!err && image && OURS.includes(image)) {
          execFile('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true }, () => resolve())
        } else resolve()
      })
    } else {
      execFile('ps', ['-p', String(pid), '-o', 'comm='], (err, out) => {
        const comm = String(out).trim()
        if (!err && OURS.some((n) => comm.endsWith(`/${n}`) || comm === n)) {
          try {
            process.kill(pid)
          } catch {
            /* gone */
          }
        }
        resolve()
      })
    }
  })
}

/**
 * A test build never touches the real system proxy: an in-memory registry stands in.
 * QCLOD_FAKE_SYSPROXY (JSON of registry values) plays another VPN's settings.
 */
function memoryRegistry(): Registry {
  const values = new Map<string, string | number>()
  try {
    const seed = JSON.parse(process.env['QCLOD_FAKE_SYSPROXY'] ?? '{}') as Record<string, string | number>
    for (const [k, v] of Object.entries(seed)) if (typeof v === 'string' || typeof v === 'number') values.set(k, v)
  } catch {
    /* none */
  }
  ;(globalThis as { __qclodSysProxy?: Map<string, string | number> }).__qclodSysProxy = values
  return {
    read: async (n) => values.get(n) ?? null,
    write: async (n, v) => void values.set(n, v),
    remove: async (n) => void values.delete(n),
    notify: async () => undefined
  }
}

/** The e2e client: says «started» without a network; QCLOD_FAKE_VPN=fail exits instead. */
function fakeClient(mode: string): ClientProcess {
  const lines: Array<(l: string) => void> = []
  const exits: Array<(c: number | null) => void> = []
  let killed = false
  setTimeout(() => {
    if (killed) return
    if (mode === 'fail') {
      lines.forEach((cb) => cb('FATAL[0000] start service: fake failure: authentication failed, status code: 404'))
      exits.forEach((cb) => cb(1))
    } else {
      lines.forEach((cb) => cb('INFO[0000] network: updated default interface Ethernet, index 1'))
      lines.forEach((cb) => cb('INFO[0000] sing-box started (0.01s)'))
    }
  }, 150)
  return {
    pid: undefined,
    onLine: (cb) => lines.push(cb),
    onExit: (cb) => exits.push(cb),
    kill: () => {
      killed = true
    }
  }
}

export function createVpnService(opts: {
  dir: string
  box: SecretBox
  send(view: unknown): void
  log(message: string): void
}): VpnService {
  const fake = __QCLOD_TEST_SEAMS__ ? process.env['QCLOD_FAKE_VPN'] : undefined
  const systemProxy = __QCLOD_TEST_SEAMS__
    ? windowsProxy(memoryRegistry())
    : process.platform === 'win32'
      ? windowsProxy(windowsRegistry())
      : process.platform === 'darwin'
        ? macProxy(nodeExec)
        : null
  return new VpnService({
    dir: opts.dir,
    box: opts.box,
    systemProxy,
    binaryPath: singBoxPath,
    ...(fake
      ? {
          spawnClient: () => fakeClient(fake),
          binaryExists: () => true,
          probe: async () => 42,
          ipThrough: async () => '203.0.113.7',
          ipDirect: async () => '198.51.100.2',
          // QCLOD_FAKE_VPN_EXIT=RU plays an exit Anthropic does not serve.
          exitThrough: async () =>
            process.env['QCLOD_FAKE_VPN_EXIT'] === 'RU'
              ? { ip: '192.0.2.9', countryCode: 'RU', country: 'Russia', timezone: 'Europe/Moscow', at: Date.now() }
              : { ip: '203.0.113.7', countryCode: 'DE', country: 'Germany', timezone: 'Europe/Berlin', at: Date.now() }
        }
      : {}),
    killOrphan,
    onChange: (v) => opts.send(v),
    log: opts.log
  })
}

export function registerVpnIpc(vpn: VpnService): void {
  ipcMain.handle(CHANNELS.vpnGet, () => vpn.view())
  ipcMain.handle(CHANNELS.vpnSetLink, (_e, raw: unknown) => {
    const link = sanitizeVpnLink(raw)
    if (link === null) throw new Error('Неверная ссылка')
    return vpn.setLink(link)
  })
  // The link goes clipboard → main: the window never holds it.
  ipcMain.handle(CHANNELS.vpnPasteLink, () => {
    const text = clipboard.readText().trim()
    if (!text) throw new Error('В буфере обмена пусто')
    const link = sanitizeVpnLink(text)
    if (link === null) throw new Error('В буфере обмена не ссылка hysteria2://')
    return vpn.setLink(link)
  })
  ipcMain.handle(CHANNELS.vpnSetOptions, (_e, raw: unknown) => vpn.setOptions(sanitizeVpnOptions(raw)))
  ipcMain.handle(CHANNELS.vpnConnect, () => vpn.connect())
  ipcMain.handle(CHANNELS.vpnCheck, () => vpn.check())
  ipcMain.handle(CHANNELS.vpnJournal, () => vpn.journalLines())
  ipcMain.handle(CHANNELS.vpnTelegram, async () => {
    const url = vpn.telegramUrl()
    if (__QCLOD_TEST_SEAMS__) {
      // e2e reads what would have been opened; a test build never launches Telegram.
      const g = globalThis as { __qclodTelegramOpens?: string[] }
      ;(g.__qclodTelegramOpens ??= []).push(url)
      return url
    }
    await shell.openExternal(url)
    return url
  })
  ipcMain.handle(CHANNELS.vpnDisconnect, () => vpn.disconnect())
}
