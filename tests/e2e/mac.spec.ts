import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asMac, barProblems } from './helpers/macBar'

const exe = process.env['QCLOD_PACKAGED_EXE']

/**
 * What only a real Mac can show: the application menu, the red button that
 * hides, the Dock icon that brings the window back. Runs in the CI `mac` job
 * on the packaged e2e build (npm run dist:e2e:mac); not headless, so the
 * window's close and activate handlers are the ones a person gets.
 */
test.skip(process.platform !== 'darwin' || !exe, 'нужен macOS и QCLOD_PACKAGED_EXE')

test('меню с «Правка», красная кнопка прячет окно, Dock возвращает его', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-mac-'))
  const app = await electron.launch({
    executablePath: exe,
    args: [],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      // The playwright config makes runs headless and off screen; this one is the real window.
      QCLOD_HEADLESS: '0',
      QCLOD_E2E_INVISIBLE: '0',
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({ steps: [], nextTurn: [{ kind: 'text', text: 'ok' }] })
    } as Record<string, string>
  })
  try {
    const win = await app.firstWindow()
    await win.locator('[data-testid="composer-input"]').waitFor({ timeout: 30000 })

    const labels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label))
    expect(labels).toContain('Правка')
    expect(await win.evaluate(() => document.documentElement.dataset['platform'])).toBe('darwin')
    // The traffic lights are the system's: the bar draws no buttons of its own.
    await expect(win.locator('[data-testid="window-close"]')).toHaveCount(0)

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()))
      .toBe(false)

    await app.evaluate(({ app: electronApp }) => electronApp.emit('activate'))
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()))
      .toBe(true)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
})

/**
 * The real title bar with the real traffic lights: nothing runs into another
 * thing or under the lights at 1440, 1100, 800 and in a split of two. The
 * pictures (the page, and the whole window with the lights by screencapture)
 * go to tests/.artifacts/mac-shots, which CI keeps as an artifact.
 */
test('шапка: светофоры, ширины и сплит без наездов', async () => {
  test.setTimeout(120000)
  const shots = join('tests', '.artifacts', 'mac-shots')
  mkdirSync(shots, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'qclod-mac-'))
  const folder = join(profile, 'очень-длинное-имя-папки-проекта-которое-не-влезает-в-шапку')
  mkdirSync(folder)
  const app = await electron.launch({
    executablePath: exe,
    args: [],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_HEADLESS: '0',
      QCLOD_E2E_INVISIBLE: '0',
      QCLOD_PICK_FOLDER: folder,
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({ steps: [], nextTurn: [{ kind: 'text', text: 'ok' }] })
    } as Record<string, string>
  })
  const snap = async (name: string): Promise<void> => {
    await win.screenshot({ path: join(shots, `${name}.png`) })
    // The native part (the lights) only a screen capture of the window shows.
    const id = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getMediaSourceId())
    const cg = id.split(':')[1]
    try {
      execFileSync('screencapture', ['-x', '-o', `-l${cg}`, join(shots, `${name}-window.png`)], { timeout: 15000 })
    } catch (err) {
      console.warn('screencapture', err instanceof Error ? err.message : String(err))
    }
  }
  const win = await app.firstWindow()
  try {
    await win.locator('[data-testid="composer-input"]').waitFor({ timeout: 30000 })
    await asMac(win, false)
    await win.locator('[data-testid="tab-new"]').click()
    await expect(win.locator('[data-testid="tab"]')).toHaveCount(2, { timeout: 15000 })
    await win.locator('[data-testid="composer-input"]').fill('Переписать модуль синхронизации вкладок так, чтобы окно не дёргалось')
    await win.keyboard.press('Enter')
    await expect(win.locator('[data-testid="title-bar-chat"]')).toBeVisible({ timeout: 15000 })
    const at = async (width: number): Promise<void> => {
      // A runner's screen may be narrower than 1440: the window gets what fits.
      const fits = await app.evaluate(({ BrowserWindow, screen }, w) => {
        const max = screen.getPrimaryDisplay().workAreaSize.width
        BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: Math.min(w, max), height: 760 })
        return Math.min(w, max)
      }, width)
      await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(fits)
      await win.waitForTimeout(400)
    }
    const problems: string[] = []
    for (const width of [1440, 1100, 800]) {
      await at(width)
      await snap(`mac-${width}`)
      problems.push(...(await barProblems(win)).map((p) => `${width}: ${p}`))
    }
    await win.locator('[data-testid="toggle-split"]').click()
    await expect(win.locator('[data-testid="chat-pane"]')).toHaveCount(2, { timeout: 15000 })
    for (const width of [1440, 1100, 800]) {
      await at(width)
      await snap(`mac-split-${width}`)
      problems.push(...(await barProblems(win)).map((p) => `split ${width}: ${p}`))
    }
    expect(problems).toEqual([])
  } finally {
    await win.screenshot({ path: join(shots, 'last.png') }).catch(() => undefined)
    await app.close().catch(() => undefined)
    rmSync(profile, { recursive: true, force: true })
  }
})
