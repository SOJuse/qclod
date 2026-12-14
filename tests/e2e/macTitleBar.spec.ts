import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shot } from './helpers/shot'
import { launchQclod } from './helpers/launch'
import { asMac, barProblems, macLook } from './helpers/macBar'

/**
 * The Mac's title bar, imitated on any machine (helpers/macBar.ts): nothing in
 * the bar or a pane's header runs into another thing or under the traffic
 * lights, at 1440, 1100 and 800 and in a split of two. QCLOD_SHOT_DIR keeps
 * the pictures. The real one is in mac.spec.ts (CI `mac`).
 */
const LONG = 'Переписать модуль синхронизации вкладок так, чтобы окно не дёргалось при сжатии и сплите'

test('шапка на Mac: ничего не наезжает при 1440, 1100, 800 и в сплите', async () => {
  test.setTimeout(120000)
  // A chat in a folder with a long name: the words give way, the buttons stay.
  const root = mkdtempSync(join(tmpdir(), 'qclod-macbar-'))
  const folder = join(root, 'очень-длинное-имя-папки-проекта-которое-не-влезает-в-шапку')
  mkdirSync(folder)
  const { app, win } = await launchQclod({
    ...macLook(),
    size: { width: 1440, height: 900 },
    env: { QCLOD_PICK_FOLDER: folder },
    script: { steps: [], nextTurn: [{ kind: 'text', text: 'ok' }] }
  })
  const at = async (width: number): Promise<void> => {
    // macOS keeps a window on its screen (a runner's is 1024 wide): there it gets what fits.
    const fits = await app.evaluate(({ BrowserWindow, screen }, w) => {
      const max = process.platform === 'darwin' ? screen.getPrimaryDisplay().workAreaSize.width : w
      BrowserWindow.getAllWindows()[0]!.setSize(Math.min(w, max), 700)
      return Math.min(w, max)
    }, width)
    await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(fits)
    await win.waitForTimeout(300)
  }
  try {
    await asMac(win, process.platform !== 'darwin')
    await win.locator('[data-testid="tab-new"]').click()
    await expect(win.locator('[data-testid="tab"]')).toHaveCount(2, { timeout: 15000 })
    await win.locator('[data-testid="composer-input"]').fill(LONG)
    await win.keyboard.press('Enter')
    await expect(win.locator('[data-testid="title-bar-chat"]')).toBeVisible({ timeout: 15000 })
    for (const width of [1440, 1100, 800]) {
      await at(width)
      await shot(win, `mac-titlebar-${width}`)
      expect(await barProblems(win), `${width}px`).toEqual([])
    }
    // A split of two, wide and at the window's narrowest.
    await win.locator('[data-testid="toggle-split"]').click()
    await expect(win.locator('[data-testid="chat-pane"]')).toHaveCount(2, { timeout: 15000 })
    for (const width of [1440, 1100, 800]) {
      await at(width)
      await shot(win, `mac-titlebar-split-${width}`)
      expect(await barProblems(win), `split ${width}px`).toEqual([])
    }
  } finally {
    await win.screenshot({ path: 'tests/.artifacts/macTitleBar-last.png' }).catch(() => undefined)
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
