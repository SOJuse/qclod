// 1.1.0 through the window: starter prompts, the sidebar's own manners (rename,
// order, «Прошлые» off by default), the VPN's port and where a web link opens.
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { launchQclod } from './helpers/launch'

const chats = (win: Page): Locator => win.locator('[data-testid="tab"]')
const pastSessions = (win: Page): Locator => win.locator('[data-testid="sidebar-session"]')
const chatIds = (win: Page): Promise<Array<string | null>> =>
  chats(win).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-tab')))

/** The window read again from main: what survives it is what main holds and tabs.json keeps. */
async function reloadWindow(win: Page): Promise<void> {
  await win.reload()
  await win.waitForSelector('[data-testid="composer-input"]', { timeout: 15000 })
}

test('стартовые промты: «Добавить примеры» — три кнопки; клик отправляет заполненный текст, чат называется его началом', async () => {
  const { app, win } = await launchQclod({ script: { steps: [], nextTurn: [{ kind: 'text', text: 'принято' }] } })
  try {
    const starters = win.locator('[data-testid="starters"]')
    await expect(starters).toBeVisible()
    await expect(win.locator('[data-testid="starter-send"]')).toHaveCount(0)
    const folder = (await chats(win).first().locator('.tab-title').innerText()).trim()

    await win.locator('[data-testid="starter-examples"]').click()
    const buttons = win.locator('[data-testid="starter-send"]')
    await expect(buttons).toHaveCount(3)
    await expect(buttons.locator('.starter-title')).toHaveText(['Изучи проект', 'Продолжим работу', 'Ревью изменений'])

    // The first one has no place left to fill: it goes out as the chat's first message.
    await expect(buttons.first()).not.toHaveAttribute('data-needs-filling', 'true')
    await buttons.first().click()
    const sent = win.locator('[data-testid="ribbon-user"]')
    await expect(sent).toHaveCount(1, { timeout: 15000 })
    // The variables are filled in: the project's name, no «{{…}}» left.
    await expect(sent).toContainText(`Познакомься с проектом «${folder}».`)
    await expect(sent).toContainText('Пока ничего не меняй.')
    await expect(sent).not.toContainText('{{')
    await expect(win.locator('[data-testid="ribbon"]')).toContainText('принято', { timeout: 15000 })
    // A chat with something in it offers no starters.
    await expect(starters).toHaveCount(0)

    // The chat is called by the beginning of what was sent, no longer by its folder.
    const title = chats(win).first().locator('.tab-title')
    await expect(title).not.toHaveText(folder)
    const shown = (await title.innerText()).trim().replace(/…$/, '')
    expect(shown.length).toBeGreaterThan(10)
    expect(`Познакомься с проектом «${folder}».`.startsWith(shown)).toBe(true)
  } finally {
    await app.close()
  }
})

test('боковая панель: F2 и Enter переименовывают чат, название переживает перезагрузку окна', async () => {
  const { app, win } = await launchQclod({ script: { steps: [] } })
  try {
    const row = chats(win).first()
    await row.focus()
    await win.keyboard.press('F2')
    const field = win.locator('[data-testid="tab-rename"]')
    await expect(field).toBeFocused()
    await field.fill('Разбор авторизации')
    await win.keyboard.press('Enter')
    await expect(field).toHaveCount(0)
    await expect(row.locator('.tab-title')).toHaveText('Разбор авторизации')

    await reloadWindow(win)
    await expect(chats(win).first().locator('.tab-title')).toHaveText('Разбор авторизации')

    // Esc leaves the title as it was.
    await chats(win).first().focus()
    await win.keyboard.press('F2')
    await win.locator('[data-testid="tab-rename"]').fill('не то')
    await win.keyboard.press('Escape')
    await expect(win.locator('[data-testid="tab-rename"]')).toHaveCount(0)
    await expect(chats(win).first().locator('.tab-title')).toHaveText('Разбор авторизации')
  } finally {
    await app.close()
  }
})

test('боковая панель: Alt+Вниз и Alt+Вверх меняют порядок чатов проекта, порядок переживает перезагрузку окна', async () => {
  const { app, win } = await launchQclod({ script: { steps: [] } })
  try {
    await win.locator('[data-testid="project-new-chat"]').first().click()
    await expect(chats(win)).toHaveCount(2, { timeout: 15000 })
    const [first, second] = await chatIds(win)
    expect(first).not.toBe(second)
    const rowOf = (id: string | null): Locator => win.locator(`[data-testid="tab"][data-tab="${id}"]`)

    await rowOf(first).focus()
    await win.keyboard.press('Alt+ArrowDown')
    await expect.poll(() => chatIds(win)).toEqual([second, first])
    await reloadWindow(win)
    await expect.poll(() => chatIds(win)).toEqual([second, first])

    await rowOf(first).focus()
    await win.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => chatIds(win)).toEqual([first, second])
    await reloadWindow(win)
    await expect.poll(() => chatIds(win)).toEqual([first, second])

    // The first chat has nowhere higher to go.
    await rowOf(first).focus()
    await win.keyboard.press('Alt+ArrowUp')
    await expect.poll(() => chatIds(win)).toEqual([first, second])
  } finally {
    await app.close()
  }
})

const HISTORY = {
  sessions: [
    { sessionId: 'прошлая-1', summary: 'Починка вставки файлов', lastModified: Date.now() - 60 * 60_000, firstPrompt: 'вставка не работает' },
    { sessionId: 'прошлая-2', summary: 'Переезд на SDK', lastModified: Date.now() - 120 * 60_000, firstPrompt: 'перепишем ядро' }
  ],
  messages: {}
}

test('боковая панель: «Прошлые» по умолчанию скрыты и появляются, когда включена настройка', async () => {
  const { app, win } = await launchQclod({ script: { steps: [] }, env: { QCLOD_FAKE_HISTORY: JSON.stringify(HISTORY) } })
  try {
    await expect(chats(win)).toHaveCount(1)
    // The folder does have past conversations: the empty chat lists them.
    await expect(win.locator('[data-testid="empty-recent"]')).toHaveCount(2, { timeout: 15000 })
    await expect(pastSessions(win)).toHaveCount(0)
    await expect(win.locator('[data-testid="sidebar-past-head"]')).toHaveCount(0)

    await win.locator('[data-testid="open-settings"]').click()
    await win.locator('[data-testid="settings-nav-window"]').click()
    const toggle = win.locator('[data-testid="setting-sidebarPast"]')
    await expect(toggle).not.toBeChecked()
    await toggle.check()
    await expect(win.locator('[data-testid="settings-saved"]')).toBeVisible()
    await win.keyboard.press('Escape')
    await expect(win.locator('[data-testid="settings"]')).toHaveCount(0)

    await expect(win.locator('[data-testid="sidebar-past-head"]')).toHaveText('Прошлые', { timeout: 15000 })
    await expect(pastSessions(win)).toHaveCount(2)
    await expect(pastSessions(win).first()).toContainText('Починка вставки файлов')
  } finally {
    await app.close()
  }
})

test('VPN: «Порт» — «Авто» по умолчанию; свой порт 1023 не принят, 1080 принят', async () => {
  // The fake client (QCLOD_FAKE_VPN) starts no sing-box: what is checked is the
  // control and what main answers to it, not a listener on the port.
  const { app, win } = await launchQclod({ script: { steps: [] }, env: { QCLOD_FAKE_VPN: '1' } })
  try {
    await win.locator('[data-testid="vpn-button"]').click()
    await win.locator('[data-testid="vpn-settings"]').click()
    await expect(win.locator('[data-testid="settings"]')).toBeVisible()

    const auto = win.locator('[data-testid="vpn-port-auto"]')
    const custom = win.locator('[data-testid="vpn-port-custom"]')
    await expect(auto).toHaveText('Авто')
    await expect(auto).toHaveAttribute('aria-pressed', 'true')
    await expect(custom).toHaveAttribute('aria-pressed', 'false')
    await expect(win.locator('[data-testid="vpn-port-input"]')).toHaveCount(0)
    await expect(win.locator('[data-testid="vpn-port-address"]')).toHaveText(/^127\.0\.0\.1:\d+$/)

    await custom.click()
    const input = win.locator('[data-testid="vpn-port-input"]')
    const apply = win.locator('[data-testid="vpn-port-apply"]')
    const error = win.locator('[data-testid="vpn-port-error"]')
    await input.fill('1023')
    await apply.click()
    await expect(error).toHaveText('Порт — целое число от 1024 до 65535')
    await expect(input).toHaveAttribute('aria-invalid', 'true')

    await input.fill('1080')
    await apply.click()
    await expect(error).toHaveCount(0)
    // Main took it: the button has nothing left to apply, and the address is that port.
    await expect(apply).toBeDisabled()
    // The keyboard stays with the field: a disabled button would swallow Esc.
    await expect(input).toBeFocused()
    await expect(win.locator('[data-testid="vpn-port-address"]')).toHaveText('127.0.0.1:1080')

    // It is the setting, not the field's own memory.
    await win.keyboard.press('Escape')
    await expect(win.locator('[data-testid="settings"]')).toHaveCount(0)
    await win.locator('[data-testid="vpn-button"]').click()
    await win.locator('[data-testid="vpn-settings"]').click()
    await expect(custom).toHaveAttribute('aria-pressed', 'true')
    await expect(input).toHaveValue('1080')

    await auto.click()
    await expect(auto).toHaveAttribute('aria-pressed', 'true')
    await expect(input).toHaveCount(0)
    await expect(error).toHaveCount(0)
  } finally {
    await app.close()
  }
})

/** The system browser's opener replaced by a list; «Просмотр» keeps its own (the e2e seam in main/index.ts). */
async function watchLinks(app: ElectronApplication): Promise<() => Promise<{ browser: string[]; viewer: string[] }>> {
  await app.evaluate(({ shell }) => {
    const g = globalThis as { __opened?: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened!.push(url)
    }
  })
  return () =>
    app.evaluate(() => {
      const g = globalThis as { __opened?: string[]; __qclodViewerOpens?: string[] }
      return { browser: g.__opened ?? [], viewer: g.__qclodViewerOpens ?? [] }
    })
}

const LINKS = 'Откройте [страницу Claude](https://claude.ai/new) и [пример](https://example.com/x).'

test('ссылки по умолчанию: адрес Claude — в «Просмотр», остальное — в браузер', async () => {
  const { app, win } = await launchQclod({ script: { steps: [{ kind: 'text', text: LINKS }] } })
  try {
    const opened = await watchLinks(app)
    const answer = win.locator('[data-testid="ribbon-agentText"]').first()
    await expect(answer.locator('a.md-link')).toHaveCount(2, { timeout: 15000 })

    await answer.locator('a.md-link', { hasText: 'страницу Claude' }).click()
    await expect.poll(opened).toEqual({ browser: [], viewer: ['https://claude.ai/new'] })

    await answer.locator('a.md-link', { hasText: 'пример' }).click()
    await expect.poll(opened).toEqual({ browser: ['https://example.com/x'], viewer: ['https://claude.ai/new'] })
    // The window itself went nowhere.
    await expect(win.locator('[data-testid="composer-input"]')).toBeVisible()
  } finally {
    await app.close()
  }
})

test('ссылки: «Все — в браузере» — и адрес Claude уходит в браузер', async () => {
  const { app, win } = await launchQclod({ script: { steps: [{ kind: 'text', text: LINKS }] }, settings: { openLinks: 'browser' } })
  try {
    const opened = await watchLinks(app)
    const answer = win.locator('[data-testid="ribbon-agentText"]').first()
    await expect(answer.locator('a.md-link')).toHaveCount(2, { timeout: 15000 })
    await answer.locator('a.md-link', { hasText: 'страницу Claude' }).click()
    await expect.poll(opened).toEqual({ browser: ['https://claude.ai/new'], viewer: [] })
  } finally {
    await app.close()
  }
})
