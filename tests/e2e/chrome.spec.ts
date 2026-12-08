import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * «Связь с Chrome» (phone-chrome): a local chat's Claude Code starts with
 * --chrome, the panel shows Claude in Chrome as the CLI reports it, and the
 * setting in «Запуск агента» turns it off for the next start. The /chrome
 * state is the one a live CLI 2.1.317 gave (getChromeDialog, with --chrome).
 */
const DIALOG = {
  allowed: true,
  subscriber: true,
  wsl: false,
  installed: true,
  connected: true,
  enabled_by_default: true,
  at_startup: false
}

async function launch(env: Record<string, string> = {}): Promise<{ app: ElectronApplication; profile: string; win: Page }> {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-chrome-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({
        steps: [],
        nextTurn: [{ kind: 'text', text: 'готово' }],
        chromeDialog: DIALOG,
        init: { mcpServers: [{ name: 'claude-in-chrome', status: 'connected' }] }
      }),
      ...env
    } as Record<string, string>
  })
  const win = await app.firstWindow()
  await win.locator('[data-testid="composer-input"]').waitFor({ timeout: 15000 })
  return { app, profile, win }
}

async function close(app: ElectronApplication, profile: string): Promise<void> {
  await app.close().catch(() => undefined)
  rmSync(profile, { recursive: true, force: true })
}

const agentArgs = (app: ElectronApplication): Promise<Record<string, string | null> | null> =>
  app.evaluate(() => (globalThis as { __qclodAgentArgs?: Record<string, string | null> }).__qclodAgentArgs ?? null)

async function say(win: Page, text: string): Promise<void> {
  const input = win.locator('[data-testid="composer-input"]')
  await input.click()
  await input.fill(text)
  await input.press('Enter')
  await expect(win.locator('[data-testid="ribbon"]')).toContainText('готово', { timeout: 15000 })
}

test('по умолчанию агент стартует с --chrome, панель: Chrome включена; выключили в настройках — после перезапуска флага нет', async () => {
  const { app, profile, win } = await launch()
  try {
    await expect.poll(() => agentArgs(app), { timeout: 15000 }).toEqual({ chrome: null })
    await say(win, 'привет')
    const line = win.locator('[data-testid="panel-chrome"]')
    await expect(line).toHaveAttribute('data-state', 'connected', { timeout: 15000 })
    await expect(line).toContainText('Chrome')
    await expect(line).toContainText('включена')

    await win.locator('[data-testid="open-settings"]').click()
    await expect(win.locator('[data-testid="settings"]')).toBeVisible()
    await win.locator('[data-testid="settings-nav-agent"]').click()
    const toggle = win.locator('[data-testid="setting-chrome"]')
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await expect(win.locator('[data-testid="settings-saved"]')).toBeVisible()
    expect(JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).chrome).toBe(false)
    await win.keyboard.press('Escape')
    await expect(win.locator('[data-testid="settings"]')).toHaveCount(0)

    await win.locator('[data-testid="session-reload"]').click()
    await expect.poll(() => agentArgs(app), { timeout: 15000 }).toEqual({})
    await expect(line).toHaveAttribute('data-state', 'disabled', { timeout: 15000 })
    await expect(line).toContainText('выключена в настройках')
  } finally {
    await close(app, profile)
  }
})

test('CLI без --chrome: флаг не передаётся, панель объясняет', async () => {
  const { app, profile, win } = await launch({ QCLOD_FAKE_CHROME_FLAG: '0' })
  try {
    await expect.poll(() => agentArgs(app), { timeout: 15000 }).toEqual({})
    await expect(win.locator('[data-testid="panel-chrome"]')).toContainText('эта версия Claude Code не умеет', { timeout: 15000 })
  } finally {
    await close(app, profile)
  }
})
