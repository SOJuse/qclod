// 1.0.1: vpn — the window's copy of the VPN's state: one subscription, shared.
// 1.0.3: the mode, «Проверить», the journal, a link from the clipboard.
import { useEffect, useState } from 'react'
import type { VpnMode, VpnStatus, VpnView } from '../../shared/vpn'

let current: VpnView | null = null
const listeners = new Set<(v: VpnView) => void>()
let subscribed = false

function set(v: VpnView): void {
  current = v
  listeners.forEach((cb) => cb(v))
}

function ensure(): void {
  if (subscribed) return
  subscribed = true
  window.qclod.vpn.onChanged(set)
  void window.qclod.vpn.get().then(set, () => undefined)
}

export function useVpn(): VpnView | null {
  const [v, setV] = useState<VpnView | null>(current)
  useEffect(() => {
    ensure()
    listeners.add(setV)
    if (current) setV(current)
    return () => {
      listeners.delete(setV)
    }
  }, [])
  return v
}

/** Seconds left until `at` (ms since epoch), ticking once a second while there is one. */
export function useSecondsUntil(at: number | null | undefined): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!at) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [at])
  return at ? Math.max(0, Math.ceil((at - now) / 1000)) : null
}

/** Calls that answer with a fresh view update everyone at once. */
export const vpnActions = {
  connect: () => window.qclod.vpn.connect().then(set),
  openTelegram: () => window.qclod.vpn.openTelegram(),
  disconnect: () => window.qclod.vpn.disconnect().then(set),
  setLink: (link: string) => window.qclod.vpn.setLink(link).then(set),
  pasteLink: () => window.qclod.vpn.pasteLink().then(set),
  setMode: (mode: VpnMode) => window.qclod.vpn.setOptions({ mode }).then(set),
  setOptions: (o: { autoConnect?: boolean; sites?: string | string[] | 'defaults'; strict?: boolean; alignLocale?: boolean; fixedPort?: number | null }) => window.qclod.vpn.setOptions(o).then(set),
  check: () => window.qclod.vpn.check(),
  journal: () => window.qclod.vpn.journal()
}

/** An IPC rejection's own words, without Electron's wrapper. */
export function ipcReason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export const VPN_STATUS_TEXT: Record<VpnStatus, string> = {
  off: 'Выключен',
  connecting: 'Подключается',
  connected: 'Подключён',
  reconnecting: 'Переподключается',
  error: 'Ошибка'
}

export const VPN_MODE_TEXT: Record<VpnMode, string> = {
  claude: 'Только Claude',
  sites: 'Claude + сайты'
}

export function vpnTone(s: VpnStatus): 'ok' | 'warn' | 'off' | 'critical' {
  return s === 'connected' ? 'ok' : s === 'connecting' || s === 'reconnecting' ? 'warn' : s === 'error' ? 'critical' : 'off'
}

/** «Следующая попытка через 5 с (попытка 2)». */
export function retryText(retry: VpnView['retry'], secondsLeft: number | null): string | null {
  if (!retry || secondsLeft === null) return null
  return secondsLeft > 0
    ? `Следующая попытка через ${secondsLeft} с (попытка ${retry.attempt})`
    : `Пробуем снова (попытка ${retry.attempt})`
}
