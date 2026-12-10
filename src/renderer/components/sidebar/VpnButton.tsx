// 1.0.1: vpn — the row at the foot of the sidebar: shield, «VPN», a dot of its state, the delay.
// 1.0.3: the mode in one click, the next try of a reconnect, the sites' state.
import { Shield, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { retryText, useSecondsUntil, useVpn, vpnActions, vpnTone, VPN_STATUS_TEXT } from '../../vpn/useVpn'
import { sitesLine, VpnModeSwitch } from '../../vpn/VpnModeSwitch'

export function VpnButton({ onOpenSettings }: { onOpenSettings: () => void }): JSX.Element | null {
  const vpn = useVpn()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const left = useSecondsUntil(vpn?.retry?.at)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!vpn) return null
  const tone = vpnTone(vpn.status)
  const on = vpn.enabled || vpn.status === 'connecting'
  const toggle = (): void => {
    setBusy(true)
    void (on ? vpnActions.disconnect() : vpnActions.connect()).finally(() => setBusy(false))
    setOpen(false)
  }
  const retry = vpn.enabled ? retryText(vpn.retry, left) : null
  const sites = vpn.enabled ? sitesLine(vpn) : null
  // Защита аккаунта: the shield says whether the kill-switch is on and whether something is wrong.
  const alarm = vpn.guard !== null || vpn.exitVerdict === 'blocked'
  const GuardIcon = alarm ? ShieldAlert : vpn.strict ? ShieldCheck : Shield

  return (
    <div className="vpn-row" ref={ref}>
      {open && (
        <div className="vpn-pop" role="menu" data-testid="vpn-menu">
          <div className="vpn-pop-head">
            <span className={`vpn-dot is-${tone}`} aria-hidden="true" />
            {VPN_STATUS_TEXT[vpn.status]}
            {vpn.status === 'connected' && vpn.latencyMs !== null && <span className="vpn-ms">{vpn.latencyMs} мс</span>}
          </div>
          <div className="vpn-pop-server" data-testid="vpn-server">
            {vpn.configured ? vpn.name || vpn.host : 'Ссылка не задана'}
          </div>
          {vpn.exit && (
            <div className="vpn-pop-exit" data-testid="vpn-menu-exit">
              {vpn.exit.ip} · {vpn.exit.countryCode}
              {vpn.exit.timezone ? ` · ${vpn.exit.timezone}` : ''}
            </div>
          )}
          {vpn.guard && <div className="vpn-pop-error">{vpn.guard}</div>}
          {!vpn.guard && vpn.exitVerdict === 'blocked' && <div className="vpn-pop-error">Регион выхода не обслуживается Anthropic — риск бана</div>}
          {vpn.lastError && vpn.status !== 'connected' && <div className="vpn-pop-error">{vpn.lastError}</div>}
          {retry && (
            <div className="vpn-pop-hint" data-testid="vpn-menu-retry">
              {retry}
            </div>
          )}
          {vpn.configured && (
            <button type="button" role="menuitem" className="vpn-pop-item" data-testid="vpn-toggle" disabled={busy} onClick={toggle}>
              {on ? 'Отключить' : 'Подключить'}
            </button>
          )}
          {vpn.configured && (
            <div className="vpn-pop-mode">
              <VpnModeSwitch vpn={vpn} prefix="vpn-menu" />
            </div>
          )}
          {sites && (
            <div className={sites.tone === 'warn' ? 'vpn-pop-warn' : 'vpn-pop-hint'} data-testid="vpn-menu-sites">
              {sites.text}
            </div>
          )}
          <div className="vpn-pop-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="vpn-pop-item"
            data-testid="vpn-menu-telegram"
            title={`SOCKS5 127.0.0.1:${vpn.socksPort}`}
            onClick={() => {
              setOpen(false)
              void vpnActions.openTelegram().catch(() => undefined)
            }}
          >
            Подключить Telegram
          </button>
          <button
            type="button"
            role="menuitem"
            className="vpn-pop-item"
            data-testid="vpn-settings"
            onClick={() => {
              setOpen(false)
              onOpenSettings()
            }}
          >
            Настройки VPN
          </button>
          {on && <div className="vpn-pop-hint">Применится к новым чатам; «Начать заново» — сразу.</div>}
        </div>
      )}
      <button
        type="button"
        className={`vpn-button${open ? ' is-open' : ''}`}
        data-testid="vpn-button"
        data-status={vpn.status}
        data-mode={vpn.mode}
        title={`VPN: ${VPN_STATUS_TEXT[vpn.status].toLowerCase()}${vpn.enabled ? ` · ${vpn.mode === 'sites' ? 'Claude + сайты' : 'только Claude'}` : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <GuardIcon size={14} aria-hidden="true" className={alarm ? 'vpn-alarm' : undefined} />
        <span>VPN</span>
        {vpn.exit && (
          <span className={`vpn-cc${vpn.exitVerdict === 'blocked' ? ' is-blocked' : ''}`} data-testid="vpn-exit-cc" title={`Выход: ${vpn.exit.ip} · ${vpn.exit.country}${vpn.exit.timezone ? ` · ${vpn.exit.timezone}` : ''}`}>
            {vpn.exit.countryCode}
          </span>
        )}
        <span className={`vpn-dot is-${tone}`} aria-hidden="true" />
        {vpn.status === 'connected' && vpn.latencyMs !== null && (
          <span className="vpn-ms" data-testid="vpn-latency">
            {vpn.latencyMs} мс
          </span>
        )}
        {vpn.status === 'reconnecting' && (
          <span className="vpn-ms" data-testid="vpn-reconnecting">
            {left ? `переподключение · ${left} с` : 'переподключается'}
          </span>
        )}
        {vpn.status === 'connecting' && <span className="vpn-ms">подключается</span>}
      </button>
    </div>
  )
}
