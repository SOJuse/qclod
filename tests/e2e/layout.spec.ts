import { test, expect, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchQclod } from './helpers/launch'
import { layoutProblems } from './helpers/overlap'

/**
 * Nothing runs into anything: the title bar, each pane's header, the status
 * line, the composer and the sidebar's foot, at the window's narrowest, a
 * laptop's and a wide screen's width, alone and in a split of two and three,
 * on whichever platform the suite runs (the Mac's traffic lights included).
 */
const SHOTS = process.env['QCLOD_LAYOUT_SHOTS']

const RIBBON = {
  steps: [],
  turns: [
    [
      { kind: 'text', text: 'Смотрю, как устроен вход.' },
      { kind: 'tool', name: 'Read', input: { file_path: '/проект/src/очень/длинный/путь/к/файлу/auth.ts' }, result: 'a\nb' },
      { kind: 'tool', name: 'Bash', input: { command: 'npm test -- --reporter=verbose --coverage' }, result: 'ok' },
      { kind: 'askPermission', name: 'Bash', input: { command: 'rm -rf node_modules && npm ci' } }
    ]
  ]
}

async function at(app: ElectronApplication, win: Page, width: number, height = 760): Promise<void> {
  const fits = await app.evaluate(
    ({ BrowserWindow, screen }, s) => {
      const max = screen.getPrimaryDisplay().workAreaSize
      const w = Math.min(s.width, max.width)
      BrowserWindow.getAllWindows()[0]!.setSize(w, Math.min(s.height, max.height))
      return w
    },
    { width, height }
  )
  await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(fits)
  await win.waitForTimeout(350)
}

async function check(win: Page, label: string, problems: string[]): Promise<void> {
  // The dock's height reaches the layout through a ResizeObserver, in the frame
  // that draws the change: looked at before that frame, the boxes are the old ones.
  await win.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true })
    await win.screenshot({ path: join(SHOTS, `${label}.png`) })
  }
  problems.push(...(await layoutProblems(win)).map((p) => `${label}: ${p}`))
}

test('раскладка: ничего не наезжает на 800, 1100 и 1440, в одиночку и в сплите', async () => {
  test.setTimeout(120000)
  // «Новый чат» asks for a folder: the picker answers with a second project of its own.
  const folder = mkdtempSync(join(tmpdir(), 'очень-длинное-имя-второго-проекта-'))
  const { app, win } = await launchQclod({ script: RIBBON, size: { width: 1440, height: 860 }, env: { QCLOD_PICK_FOLDER: folder } })
  const problems: string[] = []
  try {
    const input = win.locator('[data-testid="composer-input"]')
    await input.fill('Переписать модуль синхронизации вкладок так, чтобы окно не дёргалось при переключении')
    await input.press('Enter')
    await expect(win.locator('[data-testid="permission-card"], .permission-card').first()).toBeVisible({ timeout: 15000 })
    for (const width of [1440, 1100, 800]) {
      await at(app, win, width)
      await check(win, `один-${width}`, problems)
    }
    await win.locator('[data-testid="tab-new"]').click()
    await expect(win.locator('[data-testid="tab"]')).toHaveCount(2, { timeout: 15000 })
    await win.locator('[data-testid="toggle-split"]').click()
    await expect(win.locator('[data-testid="chat-pane"]')).toHaveCount(2, { timeout: 15000 })
    for (const width of [1440, 1100, 800]) {
      await at(app, win, width)
      await check(win, `сплит2-${width}`, problems)
    }
  } finally {
    await app.close()
  }
  expect(problems).toEqual([])
})

test('раскладка: вопрос агента в пустом чате не лежит поверх приветствия', async () => {
  const { app, win } = await launchQclod({
    script: { steps: [{ kind: 'askQuestion', question: 'Какой вариант панели?', header: 'Панель', options: ['Справа', 'Снизу'] }] },
    size: { width: 1180, height: 760 }
  })
  const problems: string[] = []
  try {
    await expect(win.locator('[data-testid="question-card"], .question-card').first()).toBeVisible({ timeout: 15000 })
    await check(win, 'вопрос-в-пустом', problems)
  } finally {
    await app.close()
  }
  expect(problems).toEqual([])
})
