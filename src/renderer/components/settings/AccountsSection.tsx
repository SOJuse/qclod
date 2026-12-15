import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { ACCOUNT_TEXTS, type AccountLoginProgress, type AccountView } from '../../../shared/accounts'
import type { LimitWindow } from '../../../shared/types'
import { untilReset } from '../../../shared/format'
import { accountActions, accountLine, useAccounts } from '../../accounts/useAccounts'
import { useAppStore } from '../../state/useAppStore'
import { reasonOf } from '../../ui/StateView'
import { ServerLoginView, type LoginProgress } from '../servers/ServerLoginDialog'
import { Field, Group, Toggle } from './parts'
import '../servers/servers.css'
import './AccountsSection.css'

/** «5 ч: 85 % · неделя: 40 %» — what a chat of the account last saw. */
export function limitsLine(limits: AccountView['limits'], now: number): string | null {
  if (!limits) return null
  const part = (name: string, w: LimitWindow | null): string | null =>
    w && w.resetsAt * 1000 > now ? `${name}: ${Math.round(w.utilization * 100)} %` : null
  const parts = [part('5 ч', limits.fiveHour), part('неделя', limits.sevenDay)].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** «Лимит исчерпан, сброс через 2 ч» — the reset an account's chat ran into. */
export function limitedLine(until: number | undefined, now: number): string | null {
  if (until === undefined || until <= now) return null
  return `Лимит исчерпан, сброс ${untilReset(Math.floor(until / 1000), now)}`
}

/** «Удалить учётку» asks first: its chats go back to «Основная», its folder is deleted. */
export function removeAccountQuestion(account: AccountView, openChats: number): string {
  const chats = openChats > 0 ? ` Её чаты (${openChats}) перейдут на «Основную».` : ''
  return `Удалить учётку «${account.name}»?${chats} Папка профиля с её историей будет удалена.`
}

function AccountCard({
  account,
  first,
  last,
  openChats,
  onLogin
}: {
  account: AccountView
  first: boolean
  last: boolean
  openChats: number
  onLogin: () => void
}): JSX.Element {
  const [removing, setRemoving] = useState(false)
  // «Основная» is Claude Code itself on this computer: its «Выйти» is asked about first (hotfix 1.0.5).
  const [loggingOut, setLoggingOut] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = Date.now()
  const limited = limitedLine(account.limitedUntil, now)
  const limits = limitsLine(account.limits, now)
  const fail = (err: unknown): void => setError(reasonOf(err))
  return (
    <section className="server-card account-card" data-testid="account-card" data-account={account.id}>
      <div className="server-card-head">
        <span className="account-name" data-testid="account-name">
          {account.name}
        </span>
        <span className="account-state" data-state={account.loggedIn === true ? 'in' : account.loggedIn === false ? 'out' : 'unknown'}>
          {accountLine(account)}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label="Выше в порядке переключения"
          title="Выше в порядке переключения"
          disabled={first}
          onClick={() => void accountActions.move(account.id, -1).catch(fail)}
        >
          <ArrowUp size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-label="Ниже в порядке переключения"
          title="Ниже в порядке переключения"
          disabled={last}
          onClick={() => void accountActions.move(account.id, 1).catch(fail)}
        >
          <ArrowDown size={13} aria-hidden="true" />
        </button>
      </div>
      {(limited || limits) && (
        <p className="field-hint" data-testid="account-limits">
          {[limited, limits].filter(Boolean).join(' · ')}
        </p>
      )}
      {account.problem && (
        <p className="server-error" data-testid="account-problem">
          {ACCOUNT_TEXTS.problem(account.problem)}
        </p>
      )}
      {error && (
        <p className="server-error" role="alert">
          {error}
        </p>
      )}
      {loggingOut ? (
        <div className="server-actions" role="group" aria-label="Выход из основной учётки">
          <span className="field-hint" data-testid="account-logout-question">
            Это выйдет из Claude Code на этом компьютере — и в терминале тоже. Выйти?
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLoggingOut(false)}>
            Отмена
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="account-logout-confirm"
            onClick={() => {
              setLoggingOut(false)
              void accountActions.logout(account.id, true).catch(fail)
            }}
          >
            Выйти
          </button>
        </div>
      ) : removing ? (
        <div className="server-actions" role="group" aria-label="Удаление учётки">
          <span className="field-hint" data-testid="account-remove-question">
            {removeAccountQuestion(account, openChats)}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(false)}>
            Отмена
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="account-remove-confirm"
            onClick={() => {
              setRemoving(false)
              void accountActions.remove(account.id).catch(fail)
            }}
          >
            Удалить
          </button>
        </div>
      ) : (
        <div className="server-actions">
          {account.loggedIn === true ? (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="account-logout"
              onClick={() => (account.main ? setLoggingOut(true) : void accountActions.logout(account.id).catch(fail))}
            >
              Выйти
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" data-testid="account-login" onClick={onLogin}>
              Войти
            </button>
          )}
          {!account.main && (
            <button type="button" className="btn btn-ghost btn-sm" data-testid="account-remove" onClick={() => setRemoving(true)}>
              Удалить
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** `claude auth login` under the account's profile: the link to open and the code to paste back. */
export function AccountLoginDialog({ account, onClose }: { account: AccountView; onClose: () => void }): JSX.Element {
  const [progress, setProgress] = useState<LoginProgress | null>(null)
  const start = (): void => {
    setProgress({ state: 'starting' })
    window.qclod.accounts.login(account.id).catch((err: unknown) => setProgress({ state: 'failed', error: reasonOf(err) }))
  }
  useEffect(() => {
    const off = window.qclod.accounts.onLoginProgress((e: AccountLoginProgress) => {
      if (e.accountId !== account.id) return
      const { accountId: _a, ...rest } = e
      // «Готово» is the end: a late «checking» from the same login does not take it back.
      setProgress((was) => (was?.state === 'done' ? was : rest))
    })
    start()
    return () => {
      off()
      void window.qclod.accounts.loginCancel(account.id).catch(() => undefined)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id])
  return (
    <ServerLoginView
      title={`Вход в Claude — учётка «${account.name}»`}
      lead="1. Откройте ссылку и войдите в аккаунт Claude для этой учётки (браузер мог открыться сам)"
      progress={progress}
      onOpenLink={(url) => void window.qclod.openExternal(url)}
      onCode={(code) =>
        void window.qclod.accounts
          .loginCode(account.id, code)
          .catch((err: unknown) => setProgress({ state: 'failed', error: reasonOf(err) }))
      }
      onRetry={start}
      onClose={onClose}
    />
  )
}

/**
 * «Учётки»: профили Claude Code — у каждого свой вход и своя история. Чат
 * выбирает учётку сам (строка под полем ввода); здесь — список, вход, учётка
 * нового чата и переключение при лимите.
 */
export function AccountsSection(): JSX.Element {
  const view = useAccounts()
  const tabs = useAppStore((s) => s.tabs)
  const [name, setName] = useState('')
  const [starter, setStarter] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loginFor, setLoginFor] = useState<string | null>(null)
  useEffect(() => {
    void accountActions.refresh().catch(() => undefined)
  }, [])
  const add = (): void => {
    const text = name.trim()
    if (text === '') return
    setError(null)
    accountActions.add(text, starter).then(
      () => setName(''),
      (err: unknown) => setError(reasonOf(err))
    )
  }
  const loginAccount = view.accounts.find((a) => a.id === loginFor) ?? null
  return (
    <>
      <Group>
        <p className="settings-hint">
          Учётка — отдельный профиль Claude Code со своим входом и историей. Учётку чата меняют в строке под полем
          ввода; разговор продолжится под новой учёткой.
        </p>
        {view.accounts.map((account, i) => (
          <AccountCard
            key={account.id}
            account={account}
            first={i === 0}
            last={i === view.accounts.length - 1}
            openChats={tabs.filter((t) => t.accountId === account.id).length}
            onLogin={() => setLoginFor(account.id)}
          />
        ))}
        <form
          className="account-add"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <input
            className="field"
            data-testid="account-add-name"
            aria-label="Имя новой учётки"
            placeholder="Имя новой учётки"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn btn-sm" data-testid="account-add" disabled={name.trim() === ''}>
            Добавить учётку
          </button>
        </form>
        <Toggle id="accountStarter" label="Взять мои настройки и MCP" checked={starter} onChange={setStarter} />
        {error && (
          <p className="server-error" role="alert">
            {error}
          </p>
        )}
      </Group>
      <Group>
        <Field label="Учётка нового чата">
          <select
            className="field"
            data-testid="account-default"
            value={view.defaultId}
            onChange={(e) => void accountActions.setOptions({ defaultId: e.target.value }).catch(() => undefined)}
          >
            {view.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        <Toggle
          id="accountSwitchOnLimit"
          label="При лимите переключаться на следующую учётку"
          checked={view.switchOnLimit}
          onChange={(switchOnLimit) => void accountActions.setOptions({ switchOnLimit }).catch(() => undefined)}
        />
        <p className="settings-hint">
          Когда у учётки чата кончился лимит, Qclod переведёт чат на следующую по списку учётку, где вы вошли и лимит
          не исчерпан, и продолжит работу. Если такой нет — подождёт сброса, как обычно.
        </p>
      </Group>
      {loginAccount && <AccountLoginDialog account={loginAccount} onClose={() => setLoginFor(null)} />}
    </>
  )
}
