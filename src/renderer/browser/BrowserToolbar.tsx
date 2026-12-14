import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw, X } from 'lucide-react'
import { routeLabel, type BrowserAction, type BrowserState } from '../../shared/browserChannels'
import { normalizeAddress } from '../../shared/webLinks'
import { CopyButton } from '../components/CopyButton'

const EMPTY: BrowserState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  route: { kind: 'direct' },
  error: null
}

/** What the tunnel indicator says in full, on hover. */
function routeTitle(state: BrowserState): string {
  const r = state.route
  if (r.kind === 'direct') return 'Страница открыта без VPN — с адреса компьютера'
  if (r.kind === 'blocked') return r.reason
  return r.up ? 'Страница идёт через туннель Qclod VPN' : 'VPN включён, туннель ещё не работает — страница ждёт его'
}

/**
 * The bar of «Просмотр»: back, forward, reload or stop, the address, how the
 * page goes out, copy, the browser. Under the bar main shows the page; when
 * there is none to show (strict mode, a failed load) — the reason, here.
 */
export function BrowserToolbar(): JSX.Element {
  const api = window.qclodBrowser
  const [state, setState] = useState<BrowserState>(EMPTY)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState(false)
  const [bad, setBad] = useState(false)
  const field = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const off = api.onState(setState)
    void api.get().then((s) => s && setState(s))
    return off
  }, [api])

  // The field shows where the page is, unless the person is typing in it.
  useEffect(() => {
    if (!editing) setText(state.url)
  }, [state.url, editing])

  const act = (action: BrowserAction): void => void api.action(action).catch(() => undefined)

  const go = (): void => {
    if (normalizeAddress(text) === null) {
      setBad(true)
      return
    }
    void api.navigate(text).then((taken) => {
      if (!taken) return setBad(true)
      setEditing(false)
      field.current?.blur()
    })
  }

  const route = state.route
  return (
    <div className="browser">
      <header className="browser-bar" data-testid="browser-bar">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="browser-back"
          aria-label="Назад"
          title="Назад"
          disabled={!state.canGoBack}
          onClick={() => act('back')}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="browser-forward"
          aria-label="Вперёд"
          title="Вперёд"
          disabled={!state.canGoForward}
          onClick={() => act('forward')}
        >
          <ArrowRight size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="browser-reload"
          aria-label={state.loading ? 'Остановить' : 'Обновить'}
          title={state.loading ? 'Остановить' : 'Обновить'}
          disabled={state.url === ''}
          onClick={() => act(state.loading ? 'stop' : 'reload')}
        >
          {state.loading ? <X size={14} aria-hidden="true" /> : <RotateCw size={14} aria-hidden="true" />}
        </button>
        <input
          ref={field}
          type="text"
          className="field browser-address"
          data-testid="browser-address"
          aria-label="Адрес"
          aria-invalid={bad}
          title={bad ? 'Только адреса http и https' : undefined}
          placeholder="https://"
          spellCheck={false}
          autoComplete="off"
          value={text}
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => {
            setEditing(false)
            setBad(false)
          }}
          onChange={(e) => {
            setText(e.target.value)
            setBad(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') go()
            else if (e.key === 'Escape') field.current?.blur()
          }}
        />
        <span className={`browser-route is-${route.kind}${route.kind === 'tunnel' && !route.up ? ' is-waiting' : ''}`} data-testid="browser-route" title={routeTitle(state)}>
          {routeLabel(route)}
        </span>
        {state.url && <CopyButton text={state.url} label="Скопировать ссылку" testId="browser-copy" />}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="browser-external"
          aria-label="Открыть в браузере"
          title="Открыть в браузере"
          disabled={state.url === ''}
          onClick={() => act('external')}
        >
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      </header>
      {route.kind === 'blocked' ? (
        <main className="browser-message" role="alert" data-testid="browser-blocked">
          <h1>{route.reason}</h1>
          <p>Страница не загружается: в строгом режиме ничего не уходит в сеть мимо туннеля. Включите VPN или выключите строгий режим.</p>
          <button type="button" className="btn btn-primary" data-testid="browser-vpn-settings" onClick={() => act('vpnSettings')}>
            Настройки VPN
          </button>
        </main>
      ) : state.error ? (
        <main className="browser-message" role="alert" data-testid="browser-error">
          <h1>{state.error}</h1>
          <p className="browser-message-url">{state.url}</p>
          <button type="button" className="btn" data-testid="browser-retry" onClick={() => act('reload')}>
            Повторить
          </button>
        </main>
      ) : null}
    </div>
  )
}
