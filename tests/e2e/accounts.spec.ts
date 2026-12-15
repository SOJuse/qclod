import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchQclod, SIDEBAR_DETAILS } from './helpers/launch'

/**
 * Учётки, end to end on the fake SDK: an account added and logged in from
 * settings, a chat moved to it — its Claude Code starts with that profile's
 * CLAUDE_CONFIG_DIR and resumes the same conversation; and a limit with
 * «переключаться при лимите» moves the chat on and carries on.
 */

type Start = { cwd: string; configDir: string | null; resume: string | null }

const starts = (app: ElectronApplication): Promise<Start[]> =>
  app.evaluate(() => (globalThis as { __qclodAgentStarts?: Start[] }).__qclodAgentStarts ?? [])

async function say(win: Page, text: string): Promise<void> {
  const input = win.locator('[data-testid="composer-input"]')
  await input.click()
  await input.fill(text)
  await input.press('Enter')
}

const SESSION = 'e2e-acc-0001'

/** A Claude Code folder of the test's own, with the conversation's transcript where the CLI keeps it. */
function claudeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qclod-e2e-acc-claude-'))
  mkdirSync(join(dir, 'projects', 'e2e-project'), { recursive: true })
  writeFileSync(
    join(dir, 'projects', 'e2e-project', `${SESSION}.jsonl`),
    JSON.stringify({ type: 'user', uuid: 'u1', sessionId: SESSION, message: { role: 'user', content: 'привет' } }) + '\n'
  )
  return dir
}

test('учётка из настроек: вход, смена у чата — процесс с её CLAUDE_CONFIG_DIR и тот же разговор', async () => {
  const claude = claudeDir()
  const { app, win, profile } = await launchQclod({
    script: { sessionId: SESSION, steps: [], nextTurn: [{ kind: 'text', text: 'ответ' }] },
    env: { CLAUDE_CONFIG_DIR: claude },
    // 1.1.0: the account word on a chat's row is a detail, off by default.
    settings: SIDEBAR_DETAILS
  })
  try {
    // One account: nothing about accounts in the chat.
    await expect(win.locator('[data-testid="status-account"]')).toHaveCount(0)
    await say(win, 'привет')
    await expect(win.locator('[data-testid="ribbon"]')).toContainText('ответ', { timeout: 15000 })

    await win.locator('[data-testid="open-settings"]').click()
    await win.locator('[data-testid="settings-nav-accounts"]').click()
    await win.locator('[data-testid="setting-accountStarter"]').uncheck()
    await win.locator('[data-testid="account-add-name"]').fill('Работа')
    await win.locator('[data-testid="account-add"]').click()
    const card = win.locator('[data-testid="account-card"]', { hasText: 'Работа' })
    await expect(card).toContainText('вход не выполнен')
    await card.locator('[data-testid="account-login"]').click()
    await expect(win.locator('[data-testid="server-login-dialog"]')).toContainText('учётка «Работа»')
    await expect(win.locator('[data-testid="server-login-open"]')).toBeEnabled()
    // Hotfix 1.0.5: the link is Claude Code 2.1.319's own (claude.com), and the button opens it.
    await app.evaluate(({ shell }) => {
      const g = globalThis as { __opened?: string[] }
      g.__opened = []
      shell.openExternal = async (url: string) => void g.__opened!.push(url)
    })
    await win.locator('[data-testid="server-login-open"]').click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []))
      .toEqual([expect.stringContaining('https://claude.com/cai/oauth/authorize?')])
    await win.locator('[data-testid="server-login-code"]').fill('code-123')
    await win.locator('[data-testid="server-login-code"]').press('Enter')
    await expect(win.locator('[data-testid="server-login-done"]')).toBeVisible()
    await win.locator('[data-testid="server-login-dialog"] .sheet-foot button').click()
    await expect(card).toContainText('@test')
    const accountId = await card.getAttribute('data-account')
    await win.locator('[data-testid="close-settings"]').click()

    // Two accounts: the chat says which, and can move.
    await expect(win.locator('[data-testid="chat-header-account"]')).toHaveText('Основная')
    await expect(win.locator('[data-testid="tab-account"]')).toHaveText('Основная')
    const before = (await starts(app)).length
    await win.locator('[data-testid="status-account"]').click()
    await win.locator('[data-testid="status-account-option"]', { hasText: 'Работа' }).click()
    await expect(win.locator('[data-testid="chat-header-account"]')).toHaveText('Работа', { timeout: 15000 })
    await expect(win.locator('[data-testid="ribbon"]')).toContainText('Чат переведён на учётку «Работа».')

    await expect.poll(async () => (await starts(app)).length).toBeGreaterThan(before)
    const last = (await starts(app)).at(-1)!
    expect(last.configDir).toBe(join(profile, 'accounts', accountId!))
    expect(last.resume).toBe(SESSION)
    // The transcript went with it; the main profile's copy stayed where it was.
    expect(readFileSync(join(last.configDir!, 'projects', 'e2e-project', `${SESSION}.jsonl`), 'utf8')).toContain('привет')
    expect(readFileSync(join(claude, 'projects', 'e2e-project', `${SESSION}.jsonl`), 'utf8')).toContain('привет')
    // tabs.json keeps it.
    const tabs = JSON.parse(readFileSync(join(profile, 'tabs.json'), 'utf8')) as Array<{ accountId?: string }>
    expect(tabs[0]!.accountId).toBe(accountId)

    // The conversation goes on there.
    await say(win, 'дальше')
    await expect(win.locator('[data-testid="ribbon-agentText"]', { hasText: 'ответ' })).toHaveCount(2, { timeout: 15000 })
  } finally {
    await app.close()
    rmSync(claude, { recursive: true, force: true })
  }
})

test('лимит основной учётки с «переключаться при лимите» — чат на следующей учётке и «продолжай»', async () => {
  const claude = claudeDir()
  const userData = mkdtempSync(join(tmpdir(), 'qclod-e2e-acc-'))
  writeFileSync(
    join(userData, 'accounts.json'),
    JSON.stringify({
      accounts: [
        { id: 'main', name: 'Основная' },
        { id: 'acc-work', name: 'Работа' }
      ],
      defaultId: 'main',
      switchOnLimit: true,
      limitedUntil: {}
    })
  )
  mkdirSync(join(userData, 'accounts', 'acc-work'), { recursive: true })
  const { app, win } = await launchQclod({
    script: {
      sessionId: SESSION,
      steps: [],
      // The main profile runs into the limit; «Работа» goes through and answers.
      nextTurn: [{ kind: 'limitHit', resetsInMs: 600_000, mainOnly: true }, { kind: 'text', text: 'сделано под другой учёткой' }]
    },
    env: { CLAUDE_CONFIG_DIR: claude, QCLOD_USER_DATA: userData, QCLOD_FAKE_ACCOUNTS_IN: '1', QCLOD_AUTONOMY_NO_JITTER: '1' }
  })
  try {
    await say(win, 'работай')
    const ribbon = win.locator('[data-testid="ribbon"]')
    await expect(ribbon).toContainText('Лимит учётки «Основная» — переключились на «Работа».', { timeout: 20000 })
    await expect(ribbon).toContainText('сделано под другой учёткой', { timeout: 20000 })
    await expect(ribbon).toContainText('продолжай')
    await expect(ribbon).not.toContainText('Лимит подписки исчерпан')
    await expect(win.locator('[data-testid="chat-header-account"]')).toHaveText('Работа')
    const last = (await starts(app)).at(-1)!
    expect(last.configDir).toBe(join(userData, 'accounts', 'acc-work'))
    expect(last.resume).toBe(SESSION)

    // The main account's reset is remembered, so the next limit does not jump back to it.
    const saved = JSON.parse(readFileSync(join(userData, 'accounts.json'), 'utf8')) as { limitedUntil: Record<string, number> }
    expect(saved.limitedUntil['main']).toBeGreaterThan(Date.now())
  } finally {
    await app.close()
    rmSync(userData, { recursive: true, force: true })
    rmSync(claude, { recursive: true, force: true })
  }
})

test('hotfix 1.0.5: «Выйти» у «Основной» сначала спрашивает — это выход из Claude Code на компьютере', async () => {
  const claude = claudeDir()
  const { app, win } = await launchQclod({ script: { steps: [] }, env: { CLAUDE_CONFIG_DIR: claude } })
  try {
    await win.locator('[data-testid="open-settings"]').click()
    await win.locator('[data-testid="settings-nav-accounts"]').click()
    const main = win.locator('[data-testid="account-card"]').first()
    await expect(main).toContainText('@test', { timeout: 15000 })
    await main.locator('[data-testid="account-logout"]').click()
    await expect(main.locator('[data-testid="account-logout-question"]')).toContainText(
      'Это выйдет из Claude Code на этом компьютере'
    )
    await main.getByRole('button', { name: 'Отмена' }).click()
    await expect(main).toContainText('@test')
    // The window alone cannot log the main account out: main asks for the confirmation.
    await win.evaluate(() => (window as unknown as { qclod: { accounts: { logout: (id: string) => Promise<unknown> } } }).qclod.accounts.logout('main'))
    await expect(main).toContainText('@test')
    await main.locator('[data-testid="account-logout"]').click()
    await main.locator('[data-testid="account-logout-confirm"]').click()
    await expect(main).toContainText('вход не выполнен', { timeout: 15000 })
  } finally {
    await app.close()
    rmSync(claude, { recursive: true, force: true })
  }
})
