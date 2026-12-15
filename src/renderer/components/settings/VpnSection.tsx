// 1.0.1: vpn — «VPN» in the settings: the link (kept sealed in main), auto-connect, the sites, the state.
// 1.0.3: the mode, «Проверить», a link from the clipboard, the sites one per row, the journal.
import { X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_USER_PORT, MIN_USER_PORT, parsePortText, parseSites, type VpnCheck, type VpnView } from '../../../shared/vpn'
import { ipcReason, retryText, useSecondsUntil, useVpn, vpnActions, VPN_STATUS_TEXT } from '../../vpn/useVpn'
import { sitesLine, VpnModeSwitch } from '../../vpn/VpnModeSwitch'
import { CopyButton } from '../CopyButton'
import { Field, Group, Toggle } from './parts'
import './VpnSection.css'

/**
 * 1.1.0: «Порт» — the local listener other programs use (HTTP and SOCKS5 on one
 * port). «Авто» keeps the remembered port or takes the next free one; «Свой» is
 * exactly the port typed — taken by another program, the VPN says so and stops.
 */
function PortGroup({ vpn }: { vpn: VpnView }): JSX.Element {
  const [custom, setCustom] = useState(vpn.fixedPort !== null)
  const [text, setText] = useState(vpn.fixedPort === null ? '' : String(vpn.fixedPort))
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement | null>(null)

  // The setting as main has it (another window, a refused value).
  useEffect(() => {
    setCustom(vpn.fixedPort !== null)
    if (vpn.fixedPort !== null) setText(String(vpn.fixedPort))
  }, [vpn.fixedPort])

  const send = (fixedPort: number | null): void => {
    setError(null)
    vpnActions.setOptions({ fixedPort }).catch((e) => setError(ipcReason(e)))
  }
  const apply = (): void => {
    // «Применить» goes disabled once the port is taken: a disabled button that
    // holds the focus swallows the keys, Esc for the sheet included.
    field.current?.focus()
    const port = parsePortText(text)
    if (port === null) {
      setError(`Порт — целое число от ${MIN_USER_PORT} до ${MAX_USER_PORT}`)
      return
    }
    if (port !== vpn.fixedPort) send(port)
    else setError(null)
  }
  const address = `127.0.0.1:${vpn.socksPort}`
  const shownError = error ?? vpn.portError

  return (
    <Group title="Порт">
      <div className="vpn-mode vpn-port-switch" role="group" aria-label="Порт VPN">
        <button
          type="button"
          className={`vpn-mode-item${custom ? '' : ' is-on'}`}
          data-testid="vpn-port-auto"
          title="Запомненный порт, а если он занят — следующий свободный"
          aria-pressed={!custom}
          onClick={() => {
            setCustom(false)
            setError(null)
            if (vpn.fixedPort !== null) send(null)
          }}
        >
          Авто
        </button>
        <button
          type="button"
          className={`vpn-mode-item${custom ? ' is-on' : ''}`}
          data-testid="vpn-port-custom"
          title="Ровно тот порт, что указан"
          aria-pressed={custom}
          onClick={() => {
            setCustom(true)
            if (text === '') setText(String(vpn.socksPort))
          }}
        >
          Свой
        </button>
      </div>
      {custom && (
        <div className="vpn-port-row">
          <input
            ref={field}
            type="text"
            inputMode="numeric"
            className="field"
            data-testid="vpn-port-input"
            aria-label="Порт"
            aria-invalid={shownError !== null}
            placeholder={`${MIN_USER_PORT}–${MAX_USER_PORT}`}
            maxLength={5}
            spellCheck={false}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') apply()
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-port-apply"
            title="Применить порт"
            disabled={text.trim() === '' || text.trim() === String(vpn.fixedPort ?? '')}
            onClick={apply}
          >
            Применить
          </button>
        </div>
      )}
      {shownError && (
        <p className="settings-warning" data-testid="vpn-port-error">
          {shownError}
        </p>
      )}
      <p className="vpn-port-address">
        <code data-testid="vpn-port-address">{address}</code>
        <span>HTTP и SOCKS5 — для браузера и других программ</span>
        <CopyButton text={address} label="Скопировать адрес" testId="vpn-port-copy" />
      </p>
      <p className="settings-hint">
        {custom
          ? 'Порт занят другой программой — VPN не подключится и скажет об этом, другой порт сам не возьмёт. '
          : 'Запомненный порт, а если он занят — следующий свободный. '}
        Смена порта при включённом VPN переподключает его.
      </p>
    </Group>
  )
}

function checkText(c: VpnCheck): string {
  if (c.error && c.anthropicMs === null) return c.error
  const parts = [`api.anthropic.com — ${c.anthropicMs ?? '—'} мс`, `адрес через VPN: ${c.tunnelIp ?? 'не узнать'}`]
  if (c.directIp) parts.push(`без VPN: ${c.directIp}`)
  return parts.join(' · ')
}

/** Защита аккаунта: the exit as Claude's servers see it, in one technical line. */
export function exitLine(vpn: VpnView): string | null {
  const e = vpn.exit
  if (!e) return null
  return [e.ip, `${e.countryCode} ${e.country !== e.countryCode ? e.country : ''}`.trim(), e.timezone ?? 'tz —'].join(' · ')
}

/**
 * Защита аккаунта (по мотивам claude-cage): one exit for every local `claude`,
 * checked for the region, the exit's clock, and a kill-switch that keeps
 * Claude off the computer's own address.
 */
function AccountGuard({ vpn }: { vpn: VpnView }): JSX.Element {
  const line = exitLine(vpn)
  return (
    <Group title="Защита аккаунта">
      <dl className="guard-facts" data-testid="guard-facts">
        <dt>выход</dt>
        <dd data-testid="guard-exit" data-verdict={vpn.exitVerdict}>
          {line ?? (vpn.status === 'connected' ? 'проверяется…' : 'нет — VPN не подключён')}
        </dd>
        <dt>регион</dt>
        <dd className={`guard-verdict is-${vpn.exitVerdict}`} data-testid="guard-verdict">
          {vpn.exitVerdict === 'ok' ? 'обслуживается Anthropic' : vpn.exitVerdict === 'blocked' ? 'НЕ обслуживается — риск бана' : '—'}
        </dd>
        <dt>kill-switch</dt>
        <dd data-testid="guard-state">{vpn.strict ? (vpn.guard ? 'Claude заблокирован' : 'активен') : 'выключен'}</dd>
      </dl>
      {vpn.guard && (
        <p className="settings-warning" data-testid="guard-reason">
          {vpn.guard}
        </p>
      )}
      {vpn.exitVerdict === 'blocked' && !vpn.strict && (
        <p className="settings-warning" data-testid="guard-blocked">
          Выход в регионе, который Anthropic не обслуживает. Смените сервер VPN или включите строгий режим.
        </p>
      )}
      {vpn.exitChanged && (
        <p className="settings-warning" data-testid="guard-jump">
          Страна выхода сменилась с прошлого раза — для аккаунта это выглядит как перелёт. Держите один и тот же сервер.
        </p>
      )}
      <Toggle
        id="vpnStrict"
        label="Строгий режим: без VPN Claude не запускается"
        checked={vpn.strict}
        onChange={(strict) => void vpnActions.setOptions({ strict })}
      />
      <Toggle
        id="vpnAlignLocale"
        label="Часовой пояс и локаль Claude — как у выхода"
        checked={vpn.alignLocale}
        onChange={(alignLocale) => void vpnActions.setOptions({ alignLocale })}
      />
      <p className="settings-hint">
        Через туннель идут чаты, вход в учётки (`claude auth login`), их проверка и выход, «Открыть терминал». Строгий режим ещё
        выключает телеметрию и отчёты об ошибках Claude Code и не даёт запустить его ни мимо туннеля, ни через выход в
        необслуживаемом регионе. Браузер при входе идёт своим путём — для него режим «Claude + сайты».
      </p>
    </Group>
  )
}

export function VpnSection(): JSX.Element {
  const vpn = useVpn()
  const [link, setLink] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [journal, setJournal] = useState<string[] | null>(null)
  const [copied, setCopied] = useState(false)
  const left = useSecondsUntil(vpn?.retry?.at)

  const sites = vpn?.sites ?? []
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? sites.filter((s) => s.includes(q)) : sites
  }, [sites, query])

  // The open journal follows the state.
  useEffect(() => {
    if (journal === null) return
    void vpnActions.journal().then(setJournal, () => undefined)
  }, [vpn])

  if (!vpn) return <Group>Загрузка…</Group>

  const onLinkResult = (p: Promise<unknown>): void => {
    setLinkError(null)
    p.then(
      () => setLink(''),
      (e) => setLinkError(ipcReason(e))
    )
  }
  const addSite = (): void => {
    const d = adding.trim()
    if (!d) return
    // The same rule main keeps: what is not a domain is said so here, not silently dropped there.
    const got = parseSites(d)
    if (got.length === 0) {
      setAddError('Это не похоже на домен — например, example.com')
      return
    }
    setAddError(null)
    void vpnActions.setOptions({ sites: [...sites, ...got] }).then(() => setAdding(''))
  }
  const removeSite = (d: string): void => void vpnActions.setOptions({ sites: sites.filter((s) => s !== d) })
  const runCheck = (): void => {
    setChecking(true)
    void vpnActions.check().finally(() => setChecking(false))
  }
  const on = vpn.enabled || vpn.status === 'connecting'
  const retry = vpn.enabled ? retryText(vpn.retry, left) : null
  const sitesInfo = vpn.enabled ? sitesLine(vpn) : null

  return (
    <>
      <AccountGuard vpn={vpn} />
      <Group>
        <p className="settings-hint">
          Claude Code (локальные чаты) ходит строго через этот туннель: без него он ждёт, а не идёт напрямую. Всё остальное на
          компьютере — как обычно: напрямую или через другой VPN, если он включён. Серверные чаты и сам Qclod идут мимо.
        </p>
        <Field label="Ссылка hysteria2://">
          <input
            type="password"
            className="field"
            data-testid="vpn-link"
            autoComplete="off"
            spellCheck={false}
            placeholder={vpn.configured ? `Сохранена: ${vpn.host}${vpn.name ? ` (${vpn.name})` : ''}` : 'Вставьте ссылку'}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && link.trim()) onLinkResult(vpnActions.setLink(link))
            }}
          />
        </Field>
        <div className="vpn-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="vpn-link-save"
            disabled={!link.trim()}
            onClick={() => onLinkResult(vpnActions.setLink(link))}
          >
            Сохранить
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-link-paste"
            title="Ссылка берётся из буфера обмена прямо в защищённое хранилище — окно её не видит"
            onClick={() => onLinkResult(vpnActions.pasteLink())}
          >
            Вставить из буфера
          </button>
          {vpn.configured && (
            <button type="button" className="btn btn-ghost btn-sm" data-testid="vpn-link-forget" onClick={() => void vpnActions.setLink('')}>
              Забыть ссылку
            </button>
          )}
        </div>
        {linkError && (
          <p className="settings-warning" data-testid="vpn-link-error">
            {linkError}
          </p>
        )}
        {!vpn.canStore && <p className="settings-warning">Система не даёт зашифровать ссылку — сохранить её нельзя.</p>}
        <Toggle
          id="vpnAutoConnect"
          label="Подключаться при запуске"
          checked={vpn.autoConnect}
          onChange={(autoConnect) => void vpnActions.setOptions({ autoConnect })}
        />
      </Group>
      <Group title="Состояние">
        <p data-testid="vpn-state">
          {VPN_STATUS_TEXT[vpn.status]}
          {vpn.status === 'connected' && vpn.latencyMs !== null ? ` · ${vpn.latencyMs} мс` : ''}
        </p>
        {vpn.lastError && vpn.status !== 'connected' && (
          <p className="settings-warning" data-testid="vpn-error">
            {vpn.lastError}
          </p>
        )}
        {retry && (
          <p className="settings-hint" data-testid="vpn-retry">
            {retry}
          </p>
        )}
        <div className="vpn-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-section-toggle"
            disabled={!vpn.configured}
            onClick={() => void (on ? vpnActions.disconnect() : vpnActions.connect())}
          >
            {on ? 'Отключить' : 'Подключить'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-check"
            disabled={!vpn.enabled || checking}
            onClick={runCheck}
          >
            {checking ? 'Проверяем…' : 'Проверить'}
          </button>
        </div>
        {vpn.check && (
          <p className={vpn.check.error ? 'settings-warning' : 'settings-hint'} data-testid="vpn-check-result">
            {checkText(vpn.check)}
          </p>
        )}
        <p className="settings-hint">
          Применится к новым чатам; открытые — после «Начать заново».
        </p>
      </Group>
      <Group title="Что идёт через VPN">
        <VpnModeSwitch vpn={vpn} prefix="vpn-section" />
        <p className="settings-hint">
          {vpn.mode === 'claude'
            ? 'Только Claude Code и Telegram. Браузер и остальные программы — как обычно.'
            : 'Плюс сайты из списка ниже — в браузере и программах, что следуют системному прокси.'}
        </p>
        {sitesInfo && (
          <p className={sitesInfo.tone === 'warn' ? 'settings-warning' : 'settings-hint'} data-testid="vpn-sites-state">
            {sitesInfo.text}
          </p>
        )}
      </Group>
      <PortGroup vpn={vpn} />
      <Group title="Telegram">
        <p data-testid="vpn-telegram-addr">SOCKS5 127.0.0.1:{vpn.socksPort}</p>
        <div className="vpn-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="vpn-telegram-connect"
            onClick={() => void vpnActions.openTelegram().catch(() => undefined)}
          >
            Подключить Telegram
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-telegram-copy"
            onClick={() => void navigator.clipboard.writeText(`127.0.0.1:${vpn.socksPort}`).catch(() => undefined)}
          >
            Скопировать
          </button>
        </div>
        <p className="settings-hint">Telegram ходит через VPN в обоих режимах, пока Qclod запущен и VPN подключён.</p>
      </Group>
      <Group title={`Сайты через VPN (${sites.length})`}>
        <p className="settings-hint">Для режима «Claude + сайты». Поддомены тоже.</p>
        <div className="vpn-sites-tools">
          <input
            type="search"
            className="field"
            data-testid="vpn-sites-search"
            placeholder="Найти"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <input
            type="text"
            className="field"
            data-testid="vpn-sites-add-input"
            placeholder="Добавить домен"
            spellCheck={false}
            value={adding}
            onChange={(e) => {
              setAdding(e.target.value)
              setAddError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addSite()
            }}
          />
          <button type="button" className="btn btn-ghost btn-sm" data-testid="vpn-sites-add" disabled={!adding.trim()} onClick={addSite}>
            Добавить
          </button>
        </div>
        {addError && (
          <p className="settings-warning" data-testid="vpn-sites-add-error">
            {addError}
          </p>
        )}
        <ul className="vpn-sites" data-testid="vpn-sites">
          {shown.map((d) => (
            <li key={d} className="vpn-site" data-testid="vpn-site">
              <span>{d}</span>
              <button
                type="button"
                className="vpn-site-remove"
                aria-label={`Убрать ${d}`}
                title="Убрать"
                data-testid={`vpn-site-remove-${d}`}
                onClick={() => removeSite(d)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="vpn-site is-empty">{query ? 'Ничего не найдено' : 'Список пуст'}</li>}
        </ul>
        <div className="vpn-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-sites-defaults"
            onClick={() => void vpnActions.setOptions({ sites: 'defaults' })}
          >
            Вернуть заготовки
          </button>
        </div>
      </Group>
      <Group title="Журнал подключения">
        <div className="vpn-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-journal-toggle"
            onClick={() => (journal === null ? void vpnActions.journal().then(setJournal) : setJournal(null))}
          >
            {journal === null ? 'Показать' : 'Скрыть'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vpn-journal-copy"
            onClick={() =>
              void vpnActions
                .journal()
                .then((lines) => navigator.clipboard.writeText(lines.join('\n')))
                .then(() => {
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                })
                .catch(() => undefined)
            }
          >
            {copied ? 'Скопировано' : 'Скопировать'}
          </button>
        </div>
        {journal !== null && (
          <pre className="vpn-journal" data-testid="vpn-journal">
            {journal.length ? journal.join('\n') : 'Пока пусто'}
          </pre>
        )}
        <p className="settings-hint">Последние 200 строк, без паролей и без адресов отдельных запросов.</p>
      </Group>
    </>
  )
}
