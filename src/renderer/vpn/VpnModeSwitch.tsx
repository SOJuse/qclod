// 1.0.3: vpn — «Только Claude» / «Claude + сайты» in one click (the menu and the section).
import type { VpnMode, VpnView } from '../../shared/vpn'
import { vpnActions, VPN_MODE_TEXT } from './useVpn'

const MODES: readonly VpnMode[] = ['claude', 'sites']

export function VpnModeSwitch({ vpn, prefix }: { vpn: VpnView; prefix: string }): JSX.Element {
  return (
    <div className="vpn-mode" role="group" aria-label="Что идёт через VPN">
      {MODES.map((m) => (
        <button
          key={m}
          type="button"
          className={`vpn-mode-item${vpn.mode === m ? ' is-on' : ''}`}
          data-testid={`${prefix}-mode-${m}`}
          aria-pressed={vpn.mode === m}
          title={m === 'claude' ? 'Через VPN — только Claude Code и Telegram; всё остальное как обычно' : 'Плюс сайты из списка в браузере (системный PAC)'}
          // A click on the mode already on is «try again» for the sites (after another program had the proxy).
          onClick={() => void vpnActions.setMode(m).catch(() => undefined)}
        >
          {VPN_MODE_TEXT[m]}
        </button>
      ))}
    </div>
  )
}

/** Why the sites are not on (or where the rest goes), for «Claude + сайты». */
export function sitesLine(vpn: VpnView): { text: string; tone: 'hint' | 'warn' } | null {
  if (vpn.mode !== 'sites') return null
  if (vpn.sitesState === 'blocked' || vpn.sitesState === 'unsupported') return { text: vpn.sitesNote ?? '', tone: 'warn' }
  if (vpn.sitesState === 'on') return { text: vpn.sitesNote ?? `Сайты из списка (${vpn.sites.length}) — через VPN, остальное напрямую`, tone: 'hint' }
  return vpn.enabled ? { text: 'Сайты включатся, как только туннель заработает', tone: 'hint' } : null
}
