// 1.0.1: vpn — the system proxy: set our PAC, give back what was there.
// 1.0.3: read what another VPN had set (its manual proxy is chained to, its PAC is
// left alone), macOS through networksetup; never a fight over the setting.
import { execFile } from 'node:child_process'
import { otherProxyOf, PAC_PATH, parseWindowsProxy, type OtherProxy } from './pac'

export const INTERNET_SETTINGS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

/** What was there before ours, to give back; null — the value did not exist. */
export interface SavedProxy {
  autoConfigUrl: string | null
  /** Kept from 1.0.1 records; never written back (another VPN may own it now). */
  proxyEnable: number | null
  /** macOS: the network service our PAC was set on. */
  service?: string | null
}

/** The system's proxy as it is now. */
export interface ProxyNow {
  /** Our PAC is in force. */
  ours: boolean
  /** Someone else's PAC in force (another VPN, a company's script): ours is not set over it. */
  foreignPac: string | null
  /** A manual proxy in force: the rest of the traffic is sent on to it from our PAC. */
  other: OtherProxy | null
}

export interface SystemProxy {
  read(): Promise<ProxyNow>
  /** Sets our PAC; returns what to give back (a leftover of ours keeps `previous`). */
  apply(pacUrl: string, previous: SavedProxy | null): Promise<SavedProxy>
  /** Gives back `saved`, but only while the PAC in force is ours; false — not ours, left alone. */
  restore(saved: SavedProxy | null): Promise<boolean>
}

export const isOurPac = (url: unknown): boolean => typeof url === 'string' && url.includes(PAC_PATH)

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout))
    })
  })
}

// ---- Windows: HKCU Internet Settings (no admin) ----

/** The registry, swapped in tests. */
export interface Registry {
  read(name: string): Promise<string | number | null>
  write(name: string, value: string | number): Promise<void>
  remove(name: string): Promise<void>
  /** Tells WinINet (and so browsers) the settings changed. */
  notify(): Promise<void>
}

const NOTIFY_PS =
  "$s='[DllImport(\"wininet.dll\")] public static extern bool InternetSetOption(System.IntPtr h,int o,System.IntPtr b,int l);';" +
  '$t=Add-Type -MemberDefinition $s -Name W -Namespace Q -PassThru;' +
  '[void]$t::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0);' +
  '[void]$t::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)'

export function windowsRegistry(): Registry {
  return {
    async read(name) {
      try {
        const out = await run('reg', ['query', INTERNET_SETTINGS, '/v', name])
        const m = new RegExp(`${name}\\s+(REG_\\w+)\\s+(.*)`).exec(out)
        if (!m) return null
        const v = m[2]!.trim()
        return m[1] === 'REG_DWORD' ? parseInt(v, 16) : v
      } catch {
        return null
      }
    },
    async write(name, value) {
      const type = typeof value === 'number' ? 'REG_DWORD' : 'REG_SZ'
      await run('reg', ['add', INTERNET_SETTINGS, '/v', name, '/t', type, '/d', String(value), '/f'])
    },
    async remove(name) {
      await run('reg', ['delete', INTERNET_SETTINGS, '/v', name, '/f']).catch(() => undefined)
    },
    async notify() {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', NOTIFY_PS]).catch(() => undefined)
    }
  }
}

/** Sets our PAC (AutoConfigURL only: ProxyEnable/ProxyServer stay as they are). */
export async function applyPac(reg: Registry, pacUrl: string, previous: SavedProxy | null): Promise<SavedProxy> {
  const url = await reg.read('AutoConfigURL')
  const enable = await reg.read('ProxyEnable')
  const saved: SavedProxy =
    isOurPac(url) && previous
      ? previous
      : {
          autoConfigUrl: isOurPac(url) ? null : typeof url === 'string' && url ? url : null,
          proxyEnable: typeof enable === 'number' ? enable : null
        }
  await reg.write('AutoConfigURL', pacUrl)
  await reg.notify()
  return saved
}

/** Gives back the user's own AutoConfigURL; touches nothing if the PAC there now is not ours. */
export async function restorePac(reg: Registry, saved: SavedProxy | null): Promise<boolean> {
  const url = await reg.read('AutoConfigURL')
  if (!isOurPac(url)) return false
  if (saved?.autoConfigUrl) await reg.write('AutoConfigURL', saved.autoConfigUrl)
  else await reg.remove('AutoConfigURL')
  await reg.notify()
  return true
}

export function windowsProxy(reg: Registry): SystemProxy {
  return {
    async read() {
      const url = await reg.read('AutoConfigURL')
      const enable = await reg.read('ProxyEnable')
      const server = await reg.read('ProxyServer')
      const override = await reg.read('ProxyOverride')
      const pac = typeof url === 'string' && url.trim() ? url.trim() : null
      return {
        ours: isOurPac(pac),
        foreignPac: pac && !isOurPac(pac) ? pac : null,
        other: enable === 1 ? parseWindowsProxy(typeof server === 'string' ? server : null, typeof override === 'string' ? override : null) : null
      }
    },
    apply: (pacUrl, previous) => applyPac(reg, pacUrl, previous),
    restore: (saved) => restorePac(reg, saved)
  }
}

// ---- macOS: networksetup on the service of the default route ----

export type Exec = (cmd: string, args: string[]) => Promise<string>

const NS = '/usr/sbin/networksetup'

/** `networksetup -get…proxy` → "host:port" when enabled. */
function enabledProxy(out: string): string | null {
  if (!/^Enabled:\s*Yes/im.test(out)) return null
  const server = /^Server:\s*(\S+)/im.exec(out)?.[1]
  const port = /^Port:\s*(\d+)/im.exec(out)?.[1]
  return server && port && port !== '0' ? `${server}:${port}` : null
}

/** The network service (e.g. «Wi-Fi») whose device carries the default route. */
export async function macActiveService(exec: Exec): Promise<string | null> {
  const route = await exec('/sbin/route', ['-n', 'get', 'default']).catch(() => '')
  const dev = /interface:\s*(\S+)/.exec(route)?.[1]
  if (!dev) return null
  const order = await exec(NS, ['-listnetworkserviceorder'])
  // "(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)"
  const re = /^\(\d+\)\s+(.+)\n\(Hardware Port:[^,]*,\s*Device:\s*([^)]+)\)/gm
  for (let m = re.exec(order); m; m = re.exec(order)) if (m[2]!.trim() === dev) return m[1]!.trim()
  return null
}

export function macProxy(exec: Exec): SystemProxy {
  let service: string | null = null
  const svc = async (): Promise<string> => {
    service ??= await macActiveService(exec)
    if (!service) throw new Error('не найдена активная сетевая служба')
    return service
  }
  const autoUrl = async (s: string): Promise<string | null> => {
    const out = await exec(NS, ['-getautoproxyurl', s])
    const url = /^URL:\s*(\S+)/im.exec(out)?.[1]
    return url && url !== '(null)' && /^Enabled:\s*Yes/im.test(out) ? url : null
  }
  return {
    async read() {
      const s = await svc()
      const pac = await autoUrl(s)
      const bypassOut = await exec(NS, ['-getproxybypassdomains', s]).catch(() => '')
      const other = otherProxyOf({
        http: enabledProxy(await exec(NS, ['-getwebproxy', s]).catch(() => '')),
        https: enabledProxy(await exec(NS, ['-getsecurewebproxy', s]).catch(() => '')),
        socks: enabledProxy(await exec(NS, ['-getsocksfirewallproxy', s]).catch(() => '')),
        bypass: /aren't any/i.test(bypassOut) ? null : bypassOut.split('\n').join(';')
      })
      return { ours: isOurPac(pac), foreignPac: pac && !isOurPac(pac) ? pac : null, other }
    },
    async apply(pacUrl, previous) {
      const s = await svc()
      const pac = await autoUrl(s)
      const saved: SavedProxy =
        isOurPac(pac) && previous ? previous : { autoConfigUrl: isOurPac(pac) ? null : pac, proxyEnable: null, service: s }
      await exec(NS, ['-setautoproxyurl', s, pacUrl])
      await exec(NS, ['-setautoproxystate', s, 'on'])
      return saved
    },
    async restore(saved) {
      const s = saved?.service ?? (await svc())
      if (!isOurPac(await autoUrl(s))) return false
      if (saved?.autoConfigUrl) await exec(NS, ['-setautoproxyurl', s, saved.autoConfigUrl])
      else await exec(NS, ['-setautoproxystate', s, 'off'])
      return true
    }
  }
}

export const nodeExec: Exec = run
