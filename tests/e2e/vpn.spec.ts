// 1.0.1: vpn — the row at the foot of the sidebar and the «VPN» section, with the fake client (QCLOD_FAKE_VPN).
// 1.0.3: modes, «Проверить», the journal, the clipboard, the sites list, another VPN's system proxy (QCLOD_FAKE_SYSPROXY).
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Made up: no real server, no real secret.
const LINK = 'hysteria2://fake-auth@vpn.example.org:8444/?sni=vpn.example.org&obfs=salamander&obfs-password=fake-obfs&mport=20000-40000#Тест'
/** Where the screenshots go when asked for (QCLOD_SHOTS_DIR). */
const SHOTS = process.env['QCLOD_SHOTS_DIR']

let profile: string
const apps: ElectronApplication[] = []

function launch(extra: Record<string, string> = {}): Promise<ElectronApplication> {
  return electron
    .launch({
      args: ['.'],
      env: { ...process.env, QCLOD_USER_DATA: profile, QCLOD_FAKE_VPN: '1', ...extra } as Record<string, string>
    })
    .then((a) => {
      apps.push(a)
      return a
    })
}

async function shot(win: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await win.screenshot({ path: join(SHOTS, `${name}.png`) })
}

const sysProxy = (app: ElectronApplication): Promise<Record<string, string | number>> =>
  app.evaluate(() => Object.fromEntries((globalThis as { __qclodSysProxy?: Map<string, string | number> }).__qclodSysProxy ?? []))

async function saveLink(win: Page): Promise<void> {
  await win.locator('[data-testid="vpn-button"]').click()
  await win.locator('[data-testid="vpn-settings"]').click()
  await win.locator('[data-testid="vpn-link"]').fill(LINK)
  await win.locator('[data-testid="vpn-link-save"]').click()
  await expect(win.locator('[data-testid="vpn-link"]')).toHaveAttribute('placeholder', /vpn\.example\.org/)
}

test.beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'qclod-vpn-'))
})

test.afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => undefined)
  rmSync(profile, { recursive: true, force: true })
})

test('VPN: ссылка в настройках, подключение, значок; при следующем запуске Claude стартует через прокси', async () => {
  let app = await launch()
  let win = await app.firstWindow()
  const button = win.locator('[data-testid="vpn-button"]')
  await expect(button).toBeVisible({ timeout: 15000 })
  await expect(button).toHaveAttribute('data-status', 'off')

  await button.click()
  await expect(win.locator('[data-testid="vpn-server"]')).toHaveText('Ссылка не задана')
  await win.locator('[data-testid="vpn-settings"]').click()
  await expect(win.locator('[data-testid="settings"]')).toBeVisible()

  await win.locator('[data-testid="vpn-link"]').fill('vless://nope')
  await win.locator('[data-testid="vpn-link-save"]').click()
  await expect(win.locator('[data-testid="vpn-link-error"]')).toContainText('hysteria2://')

  await win.locator('[data-testid="vpn-link"]').fill(LINK)
  await win.locator('[data-testid="vpn-link-save"]').click()
  await expect(win.locator('[data-testid="vpn-link"]')).toHaveAttribute('placeholder', /vpn\.example\.org \(Тест\)/)
  await expect(win.locator('[data-testid="vpn-site"]').first()).toHaveText('anthropic.com')
  await expect(win.locator('[data-testid="setting-vpnAutoConnect"]')).toBeChecked()
  // «Только Claude» by default.
  await expect(win.locator('[data-testid="vpn-section-mode-claude"]')).toHaveAttribute('aria-pressed', 'true')

  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-state"]')).toHaveText('Подключён · 42 мс')
  await expect(button).toHaveAttribute('data-status', 'connected')
  await expect(win.locator('[data-testid="vpn-latency"]')).toHaveText('42 мс')

  // «Проверить»: the delay, the exit address through the tunnel and without it.
  await win.locator('[data-testid="vpn-check"]').click()
  await expect(win.locator('[data-testid="vpn-check-result"]')).toHaveText(
    'api.anthropic.com — 42 мс · адрес через VPN: 203.0.113.7 · без VPN: 198.51.100.2'
  )
  // The journal: what happened, and no secret.
  await win.locator('[data-testid="vpn-journal-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-journal"]')).toContainText('Туннель работает')
  await expect(win.locator('[data-testid="vpn-journal"]')).toContainText('sing-box started')
  await shot(win, 'section-journal')
  await win.locator('[data-testid="vpn-state"]').scrollIntoViewIfNeeded()
  await win.locator('[data-testid="settings"] h3', { hasText: 'Состояние' }).evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await shot(win, 'section-check')
  // «Только Claude»: the system proxy is not touched.
  expect(await sysProxy(app)).toEqual({})

  // The secret stays in main: not in the page, not in the clear on disk.
  expect(await win.content()).not.toContain('fake-obfs')
  expect(await win.content()).not.toContain('fake-auth')
  expect(readFileSync(join(profile, 'vpn.json'), 'utf8')).not.toContain('fake-auth')

  await app.close()
  apps.splice(0)

  // Auto-connect at start; the first chat's agent is given the local proxy.
  app = await launch()
  win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toHaveAttribute('data-status', 'connected', { timeout: 15000 })
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __qclodAgentProxy?: string | null }).__qclodAgentProxy ?? 'none'), {
      timeout: 15000
    })
    .toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

  // Off: the menu says so.
  await win.locator('[data-testid="vpn-button"]').click()
  await win.locator('[data-testid="vpn-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-button"]')).toHaveAttribute('data-status', 'off')
})

test('VPN: режим в одно нажатие из меню значка — «Claude + сайты» ставит PAC и снимает его', async () => {
  const app = await launch()
  const win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  await saveLink(win)
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-button"]')).toHaveAttribute('data-status', 'connected')
  await win.keyboard.press('Escape')
  await expect(win.locator('[data-testid="settings"]')).toBeHidden()

  await win.locator('[data-testid="vpn-button"]').click()
  await expect(win.locator('[data-testid="vpn-menu-mode-claude"]')).toHaveAttribute('aria-pressed', 'true')
  await win.locator('[data-testid="vpn-menu-mode-sites"]').click()
  await expect(win.locator('[data-testid="vpn-menu-mode-sites"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(win.locator('[data-testid="vpn-menu-sites"]')).toContainText('через VPN')
  await expect.poll(async () => String((await sysProxy(app))['AutoConfigURL'] ?? '')).toContain('/qclod-vpn.pac')
  await expect(win.locator('[data-testid="vpn-button"]')).toHaveAttribute('data-mode', 'sites')
  await shot(win, 'menu-sites')
  await win.locator('[data-testid="vpn-menu-mode-claude"]').click()
  await expect.poll(async () => (await sysProxy(app))['AutoConfigURL'] ?? null).toBeNull()
  await shot(win, 'menu-claude')
})

test('VPN: другой VPN как системный прокси — остальное идёт через него, при выключении всё ровно как было', async () => {
  const before = { ProxyEnable: 1, ProxyServer: '127.0.0.1:10809', ProxyOverride: 'localhost;<local>' }
  const app = await launch({ QCLOD_FAKE_SYSPROXY: JSON.stringify(before) })
  const win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  await saveLink(win)
  await win.locator('[data-testid="vpn-section-mode-sites"]').click()
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-sites-state"]')).toContainText('через прокси 127.0.0.1:10809')
  const pac = String((await sysProxy(app))['AutoConfigURL'])
  const script = await (await fetch(pac)).text()
  expect(script).toContain('PROXY 127.0.0.1:10809; DIRECT')
  await shot(win, 'section-other-proxy')
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-state"]')).toHaveText('Выключен')
  expect(await sysProxy(app)).toEqual(before)
})

test('VPN: чужой PAC — сайты не включаются, его не трогаем, Claude работает', async () => {
  const before = { AutoConfigURL: 'http://127.0.0.1:33210/their.pac' }
  const app = await launch({ QCLOD_FAKE_SYSPROXY: JSON.stringify(before) })
  const win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  await saveLink(win)
  await win.locator('[data-testid="vpn-section-mode-sites"]').click()
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-state"]')).toHaveText('Подключён · 42 мс')
  await expect(win.locator('[data-testid="vpn-sites-state"]')).toHaveText(
    'У вас уже настроен системный прокси (другой VPN) — сайты через Qclod VPN недоступны, Claude работает'
  )
  await shot(win, 'section-foreign-pac')
  expect(await sysProxy(app)).toEqual(before)
})

test('VPN: ссылка из буфера, сайты построчно — поиск, добавление, удаление; Telegram', async () => {
  const app = await launch()
  const win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  // The menu item first (the section covers the sidebar once open).
  await win.locator('[data-testid="vpn-button"]').click()
  await win.locator('[data-testid="vpn-menu-telegram"]').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __qclodTelegramOpens?: string[] }).__qclodTelegramOpens?.length ?? 0))
    .toBe(1)
  await win.locator('[data-testid="vpn-button"]').click()
  await win.locator('[data-testid="vpn-settings"]').click()

  // The clipboard: an empty one is said so; a link goes straight to main.
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await win.locator('[data-testid="vpn-link-paste"]').click()
  await expect(win.locator('[data-testid="vpn-link-error"]')).toHaveText('В буфере обмена пусто')
  await app.evaluate(({ clipboard }, l) => clipboard.writeText(l), LINK)
  await win.locator('[data-testid="vpn-link-paste"]').click()
  await expect(win.locator('[data-testid="vpn-link"]')).toHaveAttribute('placeholder', /vpn\.example\.org \(Тест\)/)
  await expect(win.locator('[data-testid="vpn-link-error"]')).toHaveCount(0)
  expect(await win.locator('[data-testid="vpn-link"]').inputValue()).toBe('')

  await expect(win.locator('[data-testid="vpn-telegram-addr"]')).toHaveText(/^SOCKS5 127\.0\.0\.1:\d+$/)
  const port = (await win.locator('[data-testid="vpn-telegram-addr"]').innerText()).split(':')[1]!
  await win.locator('[data-testid="vpn-telegram-connect"]').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __qclodTelegramOpens?: string[] }).__qclodTelegramOpens ?? []))
    .toHaveLength(2)
  const opens = await app.evaluate(() => (globalThis as { __qclodTelegramOpens?: string[] }).__qclodTelegramOpens ?? [])
  expect(opens).toEqual([`tg://socks?server=127.0.0.1&port=${port}`, `tg://socks?server=127.0.0.1&port=${port}`])

  // Sites: search, add, junk refused, remove, presets back.
  const count = await win.locator('[data-testid="vpn-site"]').count()
  await win.locator('[data-testid="vpn-sites-search"]').fill('telegram')
  await expect(win.locator('[data-testid="vpn-site"]')).toHaveText(['telegram.org', 'telegram.me', 'web.telegram.org'])
  await win.locator('[data-testid="vpn-sites-search"]').fill('')
  await win.locator('[data-testid="vpn-sites-add-input"]').fill('not a domain')
  await win.locator('[data-testid="vpn-sites-add"]').click()
  await expect(win.locator('[data-testid="vpn-sites-add-error"]')).toBeVisible()
  await win.locator('[data-testid="vpn-sites-add-input"]').fill('https://Example.com/path')
  await win.locator('[data-testid="vpn-sites-add-input"]').press('Enter')
  await expect(win.locator('[data-testid="vpn-site"]')).toHaveCount(count + 1)
  await expect(win.locator('[data-testid="vpn-site"]').last()).toHaveText('example.com')
  await win.locator('[data-testid="vpn-site"]').last().hover()
  await win.locator('[data-testid="vpn-site-remove-t.me"]').click({ force: true })
  await expect(win.locator('[data-testid="vpn-site"]')).toHaveCount(count)
  await expect(win.locator('[data-testid="vpn-site-remove-t.me"]')).toHaveCount(0)
  await win.locator('[data-testid="vpn-sites-defaults"]').click()
  await expect(win.locator('[data-testid="vpn-site-remove-t.me"]')).toHaveCount(1)
  await expect(win.locator('[data-testid="vpn-site-remove-example.com"]')).toHaveCount(0)
})

test('VPN: клиент падает — ошибка словами и видимое переподключение', async () => {
  const app = await launch({ QCLOD_FAKE_VPN: 'fail' })
  const win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  await saveLink(win)
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="vpn-button"]')).toHaveAttribute('data-status', 'reconnecting')
  await expect(win.locator('[data-testid="vpn-error"]')).toHaveText('Сервер не принял пароль — проверьте ссылку')
  await expect(win.locator('[data-testid="vpn-retry"]')).toContainText(/попытк/)
  await expect(win.locator('[data-testid="vpn-reconnecting"]')).toBeVisible()
})

test('Защита аккаунта: страна выхода в настройках и у значка; строгий режим и регион, который Anthropic не обслуживает', async () => {
  let app = await launch()
  let win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-button"]')).toBeVisible({ timeout: 15000 })
  await saveLink(win)
  await win.locator('[data-testid="vpn-section-toggle"]').click()
  await expect(win.locator('[data-testid="guard-exit"]')).toContainText('203.0.113.7 · DE Germany · Europe/Berlin', { timeout: 15000 })
  await expect(win.locator('[data-testid="guard-verdict"]')).toContainText('обслуживается')
  await expect(win.locator('[data-testid="guard-state"]')).toHaveText('выключен')
  await win.locator('[data-testid="setting-vpnStrict"]').check()
  await expect(win.locator('[data-testid="guard-state"]')).toHaveText('активен')
  await shot(win, 'guard-ok')
  await win.keyboard.press('Escape')
  await expect(win.locator('[data-testid="vpn-exit-cc"]')).toHaveText('DE')
  await app.close()

  // The same profile, an exit in a region Anthropic does not serve: strict mode refuses Claude.
  app = await launch({ QCLOD_FAKE_VPN_EXIT: 'RU' })
  win = await app.firstWindow()
  await expect(win.locator('[data-testid="vpn-exit-cc"]')).toHaveText('RU', { timeout: 15000 })
  await win.locator('[data-testid="vpn-button"]').click()
  await expect(win.locator('[data-testid="vpn-menu"]')).toContainText('Russia (RU)')
  await win.locator('[data-testid="vpn-settings"]').click()
  await expect(win.locator('[data-testid="guard-reason"]')).toContainText('Anthropic не обслуживает')
  await expect(win.locator('[data-testid="guard-jump"]')).toBeVisible()
  await shot(win, 'guard-blocked')
})
