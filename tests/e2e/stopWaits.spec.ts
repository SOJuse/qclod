import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeTranscript } from '../fixtures/transcript.mjs'

/**
 * Hotfix 1.0.5: «Стоп» while a card waits above the input field (a question,
 * a permission, a plan) ends the turn and closes the card — and the pane
 * stays whole («В этой панели что-то сломалось — … reading 'startsWith'»).
 */

async function launch(
  script: { steps: unknown[] } & Record<string, unknown>
): Promise<{ app: ElectronApplication; profile: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-stopwait-'))
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify(script)
    } as Record<string, string>
  })
  return { app, profile }
}

async function close(app: ElectronApplication, profile: string): Promise<void> {
  await app.close().catch(() => undefined)
  rmSync(profile, { recursive: true, force: true })
}

/** The pane is whole: no error boundary, the field is there and takes text. */
async function paneIsWhole(win: Page): Promise<void> {
  // Past the frames the closing card queued.
  await win.waitForTimeout(800)
  await expect(win.getByText('В этой панели что-то сломалось')).toHaveCount(0)
  await expect(win.getByText('Окно споткнулось')).toHaveCount(0)
  const input = win.locator('[data-testid="composer-input"]')
  await expect(input).toBeVisible()
  await expect(win.locator('[data-testid="composer-send"]')).toBeVisible({ timeout: 15000 })
  await input.fill('/')
  await input.fill('ещё')
  await expect(win.getByText('В этой панели что-то сломалось')).toHaveCount(0)
}

test('«Стоп» при открытом вопросе агента: карточка вопроса остаётся, панель цела', async () => {
  const { app, profile } = await launch({
    steps: [
      { kind: 'text', text: 'спрошу' },
      { kind: 'askQuestion', question: 'Какой вариант панели?', options: ['Слева', 'Справа'] },
      { kind: 'text', text: 'после вопроса' }
    ]
  })
  try {
    const win = await app.firstWindow()
    await expect(win.locator('[data-testid="question-card"]')).toBeVisible({ timeout: 15000 })
    await win.locator('[data-testid="composer-stop"]').click()
    await paneIsWhole(win)
  } finally {
    await close(app, profile)
  }
})

test('«Стоп» при вопросе из двух частей с выбранным первым ответом: панель цела', async () => {
  const { app, profile } = await launch({
    steps: [
      {
        kind: 'askQuestion',
        questions: [
          { question: 'Где?', options: ['Слева', 'Справа'] },
          { question: 'Цвет?', options: ['Синий', 'Красный'] }
        ]
      }
    ]
  })
  try {
    const win = await app.firstWindow()
    const card = win.locator('[data-testid="question-card"]')
    await expect(card).toBeVisible({ timeout: 15000 })
    await card.locator('[data-testid="question-option"]', { hasText: 'Справа' }).click()
    await card.locator('[data-testid="question-next"]').click()
    await win.locator('[data-testid="composer-stop"]').click()
    await paneIsWhole(win)
  } finally {
    await close(app, profile)
  }
})

test('«Стоп» при открытом запросе разрешения: панель цела', async () => {
  const { app, profile } = await launch({
    steps: [{ kind: 'askPermission', name: 'Bash', input: { command: 'npm test' } }]
  })
  try {
    const win = await app.firstWindow()
    await expect(win.locator('[data-testid="permission-card"]')).toBeVisible({ timeout: 15000 })
    await win.locator('[data-testid="composer-stop"]').click()
    await paneIsWhole(win)
    await expect(win.locator('[data-testid="permission-card"]')).toHaveCount(0)
  } finally {
    await close(app, profile)
  }
})

test('«Стоп» при открытом плане: панель цела', async () => {
  const { app, profile } = await launch({
    steps: [{ kind: 'plan', plan: 'Разобрать auth.ts на три модуля' }],
    init: { permissionMode: 'plan' }
  })
  try {
    const win = await app.firstWindow()
    await expect(win.locator('[data-testid="plan-reject"]')).toBeVisible({ timeout: 15000 })
    await win.locator('[data-testid="composer-stop"]').click()
    await paneIsWhole(win)
    await expect(win.locator('[data-testid="plan-reject"]')).toHaveCount(0)
  } finally {
    await close(app, profile)
  }
})

test('«Стоп» при открытом вопросе, затем перезагрузка окна: чат открывается, main жив', async () => {
  const { app, profile } = await launch({
    steps: [{ kind: 'askQuestion', question: 'Какой вариант панели?', options: ['Слева', 'Справа'] }]
  })
  try {
    const win = await app.firstWindow()
    await expect(win.locator('[data-testid="question-card"]')).toBeVisible({ timeout: 15000 })
    await win.locator('[data-testid="composer-stop"]').click()
    await expect(win.locator('[data-testid="composer-send"]')).toBeVisible({ timeout: 15000 })
    await win.reload()
    await expect(win.locator('[data-testid="ribbon"]').first()).toBeVisible({ timeout: 15000 })
    await paneIsWhole(win)
    // main is alive and answers.
    expect(await app.evaluate(() => 1 + 1)).toBe(2)
  } finally {
    await close(app, profile)
  }
})

test('чат, остановленный при открытом вопросе (настоящий транскрипт CLI), открывается после перезапуска', async () => {
  const SESSION = '226a1f18-b445-443d-82ca-7ca09ecc8121'
  const configDir = mkdtempSync(join(tmpdir(), 'qclod-config-'))
  const project = mkdtempSync(join(tmpdir(), 'qclod-project-'))
  const profile = mkdtempSync(join(tmpdir(), 'qclod-stopwait-'))
  const raw = readFileSync(join(__dirname, '../fixtures/stoppedQuestion.json'), 'utf8')
  // The project path goes into JSON text, so its backslashes are escaped.
  const cwdInJson = JSON.stringify(project).slice(1, -1)
  const lines = JSON.parse(raw.split('__CWD__').join(cwdInJson).split('__SID__').join(SESSION))
  writeTranscript(configDir, project, SESSION, lines)
  writeFileSync(
    join(profile, 'tabs.json'),
    JSON.stringify([{ id: 'a', cwd: project, title: 'Вопрос', overrides: {}, lastSessionId: SESSION }]),
    'utf8'
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      CLAUDE_CONFIG_DIR: configDir,
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({ steps: [] })
    } as Record<string, string>
  })
  try {
    const win = await app.firstWindow()
    const ribbon = win.locator('[data-testid="ribbon"]:visible')
    await expect(ribbon).toContainText('Which side?', { timeout: 15000 })
    await paneIsWhole(win)
    expect(await app.evaluate(() => 1 + 1)).toBe(2)
  } finally {
    await app.close().catch(() => undefined)
    for (const dir of [profile, configDir, project]) rmSync(dir, { recursive: true, force: true })
  }
})
