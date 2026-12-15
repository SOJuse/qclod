import { test, expect, type Page } from '@playwright/test'
import { launchQclod } from './helpers/launch'
import { shot } from './helpers/shot'
import { GALLERY_ASKS, GALLERY_SCRIPT } from '../fixtures/gallery.mjs'

/**
 * The rendering gallery (tests/fixtures/gallery.mjs): one chat with every row
 * the ribbon draws and every Markdown construct. The spec answers its cards,
 * walks the ribbon top to bottom — it is virtualised, so only what is near the
 * view is in the DOM — and saves a screenshot of every screenful, folded
 * (gallery-NN) and with everything opened (gallery-open-NN).
 */

/** Every row kind the gallery must have shown by the end of the walk. */
const EXPECTED_ROWS = [
  'ribbon-user',
  'ribbon-agentText',
  'ribbon-thinking',
  'ribbon-tool',
  'ribbon-toolError',
  'ribbon-toolGroup',
  'ribbon-subagent',
  'ribbon-permission',
  'ribbon-question',
  'ribbon-plan',
  'ribbon-compaction',
  'ribbon-notice',
  'ribbon-turnEnd'
]

/** Every Markdown construct of the gallery's answers, by what the renderer makes of it (markdown/Markdown.tsx). */
const EXPECTED_MARKDOWN: Record<string, string> = {
  // One tag down: the window's title is the h1; «######» is a heading by role.
  'заголовок 1': '.md h2.md-h1',
  'заголовок 2': '.md h3.md-h2',
  'заголовок 3': '.md h4.md-h3',
  'заголовок 4': '.md h5.md-h4',
  'заголовок 5': '.md h6.md-h5',
  'заголовок 6': '.md [role="heading"].md-h6',
  'абзац': '.md p.md-p',
  'жирный': '.md strong',
  'курсив': '.md em',
  'зачёркнутый': '.md s',
  'код в строке': '.md code.md-code',
  'ссылка': '.md a.md-link',
  'линия': '.md .md-rule',
  'цитата': '.md blockquote.md-quote',
  'список в цитате': '.md blockquote.md-quote .md-list',
  'маркированный список': '.md ul.md-list',
  'вложенный список': '.md .md-list .md-list',
  'нумерованный список с трёх': '.md ol.md-list[start="3"]',
  'блок кода в пункте списка': '.md .md-list .md-codeblock',
  'сделанный пункт': '.md li.md-task .md-check.is-done',
  'несделанный пункт': '.md li.md-task .md-check:not(.is-done)',
  'таблица': '.md table.md-table',
  'блок кода с языком': '.md .md-codeblock .md-codeblock-lang',
  'подсветка кода': '.md .md-codeblock [class^="tok-"]'
}

/** The most screenfuls a walk takes before it gives up: the ribbon is long, not endless. */
const MAX_SCREENS = 200

interface Seen {
  /** data-testid of every row in view. */
  kinds: string[]
  /** Rows in view with nothing in them: `kind (id)`. */
  empty: string[]
  unknown: number
  atEnd: boolean
}

/** Past the effects and the measuring the last scroll set off. */
async function settle(win: Page): Promise<void> {
  await win.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)))
      )
  )
}

/** What is in view now: the rows, the empty ones among them, and whether this is the end. */
async function look(win: Page): Promise<Seen> {
  return win.evaluate(() => {
    const ribbon = document.querySelector<HTMLElement>('[data-testid="ribbon"]')!
    const view = ribbon.getBoundingClientRect()
    const kinds: string[] = []
    const empty: string[] = []
    for (const row of ribbon.querySelectorAll<HTMLElement>('.ribbon-row[data-row]')) {
      const box = row.getBoundingClientRect()
      if (box.bottom <= view.top || box.top >= view.bottom) continue
      const kind = row.dataset['testid'] ?? ''
      kinds.push(kind)
      const blank = row.innerText.trim() === '' && row.querySelector('img, svg') === null
      if (box.height < 1 || blank) empty.push(`${kind} (${row.dataset['row']})`)
    }
    return {
      kinds,
      empty,
      unknown: ribbon.querySelectorAll('[data-testid="row-unknown"]').length,
      atEnd: ribbon.scrollTop + ribbon.clientHeight >= ribbon.scrollHeight - 2
    }
  })
}

async function scrollTo(win: Page, where: 'top' | 'next'): Promise<void> {
  await win.evaluate((to) => {
    const ribbon = document.querySelector<HTMLElement>('[data-testid="ribbon"]')!
    ribbon.scrollTop = to === 'top' ? 0 : ribbon.scrollTop + Math.max(100, Math.floor(ribbon.clientHeight * 0.8))
  }, where)
  await settle(win)
}

/**
 * Opens what is folded in view: groups of calls, tool cards, agents, thinking.
 * Opening shows more of the same (an agent's steps), so it goes round a few times.
 */
async function openAllInView(win: Page): Promise<void> {
  for (let round = 0; round < 4; round++) {
    const clicked = await win.evaluate(() => {
      const ribbon = document.querySelector<HTMLElement>('[data-testid="ribbon"]')!
      const view = ribbon.getBoundingClientRect()
      const folded = [
        ...ribbon.querySelectorAll<HTMLElement>('[data-testid="tool-group-toggle"][aria-expanded="false"]'),
        ...ribbon.querySelectorAll<HTMLElement>('details:not([open]) > summary')
      ].filter((el) => {
        const box = el.getBoundingClientRect()
        return box.bottom > view.top && box.top < view.bottom
      })
      for (const el of folded) el.click()
      return folded.length
    })
    if (clicked === 0) return
    await settle(win)
  }
}

/** Walks the ribbon from the top; `each` runs on every screenful before it is looked at. */
async function walk(
  win: Page,
  name: string,
  each: (win: Page) => Promise<void> = async () => undefined
): Promise<{ kinds: Set<string>; empty: string[]; unknown: number; screens: number }> {
  const kinds = new Set<string>()
  const empty: string[] = []
  let unknown = 0
  let screens = 0
  await scrollTo(win, 'top')
  for (; screens < MAX_SCREENS; screens++) {
    await each(win)
    const seen = await look(win)
    for (const kind of seen.kinds) kinds.add(kind)
    empty.push(...seen.empty)
    unknown += seen.unknown
    await shot(win, `${name}-${String(screens + 1).padStart(2, '0')}`)
    if (seen.atEnd) break
    await scrollTo(win, 'next')
  }
  return { kinds, empty, unknown, screens: screens + 1 }
}

test('галерея: каждая строка ленты и каждая конструкция разметки нарисованы', async () => {
  test.setTimeout(300_000)
  const { app, win } = await launchQclod({ script: GALLERY_SCRIPT, size: { width: 1280, height: 900 } })
  try {
    const pinned = win.locator('[data-testid="pinned-card"]')

    // The script stops at each card until it is answered. A card's controls
    // wake a moment after it shows, hence the short rests.
    const allow = pinned.locator('[data-testid="permission-card"]', { hasText: GALLERY_ASKS.allow.input.command })
    await expect(allow).toBeVisible({ timeout: 60_000 })
    await win.waitForTimeout(600)
    await allow.locator('[data-testid="permission-allow"]').click()

    const deny = pinned.locator('[data-testid="permission-card"]', { hasText: GALLERY_ASKS.deny.input.command })
    await expect(deny).toBeVisible({ timeout: 30_000 })
    await win.waitForTimeout(600)
    await shot(win, 'gallery-card-permission')
    await deny.locator('[data-testid="permission-deny"]').click()
    await win.locator('[data-testid="permission-deny-reason"]').fill('не сейчас')
    await win.locator('[data-testid="permission-deny-send"]').click()

    const question = pinned.locator('[data-testid="question-card"]')
    await expect(question).toBeVisible({ timeout: 30_000 })
    await win.waitForTimeout(600)
    await shot(win, 'gallery-card-question')
    await question.locator('[data-testid="question-option"]', { hasText: GALLERY_ASKS.options[1]! }).click()
    // A plan gets its card in plan mode (and in «авто-да»); in any other mode
    // ExitPlanMode is one more permission. The person turns the mode on here,
    // as they would before asking for a plan.
    await win.locator('[data-testid="status-mode"]').click()
    await win.locator('[data-testid="status-mode-option"][data-id="plan"]').click()
    await expect(win.locator('[data-testid="status-mode"]')).toHaveAttribute('data-value', 'plan')
    await question.locator('[data-testid="question-submit"]').click()

    const plan = pinned.locator('[data-testid="plan-card"]')
    await expect(plan).toBeVisible({ timeout: 30_000 })
    await win.waitForTimeout(600)
    await shot(win, 'gallery-card-plan')
    await plan.locator('[data-testid="plan-approve"]').click()

    // The turn ends; following the bottom, its line is in view.
    await expect(win.locator('[data-testid="turn-end"]').last()).toBeVisible({ timeout: 60_000 })
    await expect(pinned).toHaveCount(0)
    await expect.soft(win.locator('[data-testid="todo-strip"]')).toBeVisible()
    // The background agent reports after the turn's result.
    await win.waitForTimeout(1500)

    // The next message runs into the subscription limit.
    const input = win.locator('[data-testid="composer-input"]')
    await input.click()
    await input.fill('ещё раз')
    await input.press('Enter')
    await expect
      .soft(win.locator('[data-testid="ribbon-user"]', { hasText: 'ещё раз' }))
      .toBeVisible({ timeout: 15_000 })
    // What the limit leaves in the ribbon is the app's to word; give it time to say it.
    await win.waitForTimeout(3000)
    await shot(win, 'gallery-limit')

    // Folded: as the ribbon shows it by itself.
    const markdown = new Set<string>()
    const folded = await walk(win, 'gallery', async (page) => {
      const here = await page.evaluate(
        (wanted) =>
          Object.entries(wanted)
            .filter(([, selector]) => document.querySelector(`[data-testid="ribbon"] ${selector}`) !== null)
            .map(([what]) => what),
        EXPECTED_MARKDOWN
      )
      for (const what of here) markdown.add(what)
    })
    for (const what of Object.keys(EXPECTED_MARKDOWN)) expect.soft([...markdown], `разметка: ${what}`).toContain(what)
    expect(folded.empty, 'пустые строки').toEqual([])
    expect(folded.unknown, 'строки «неизвестное событие»').toBe(0)
    expect(folded.screens, 'лента не кончилась за отведённое число экранов').toBeLessThan(MAX_SCREENS)
    for (const kind of EXPECTED_ROWS) expect.soft([...folded.kinds], kind).toContain(kind)

    // Raw markup must not show through anywhere in the answers.
    const leaked = await win.evaluate(() => document.querySelectorAll('[data-testid="ribbon"] script, [data-testid="ribbon"] img[onerror]').length)
    expect(leaked, 'сырой HTML из ответа стал разметкой').toBe(0)

    // Opened: every group, card, agent and thought in view, screen by screen.
    const opened = await walk(win, 'gallery-open', openAllInView)
    expect(opened.empty, 'пустые строки после раскрытия').toEqual([])
    expect(opened.unknown, 'строки «неизвестное событие» после раскрытия').toBe(0)
  } finally {
    await app.close()
  }
})

test('галерея: раскрытые карточки показывают своё содержимое', async () => {
  test.setTimeout(180_000)
  // No cards to answer here: the walk needs only the rows before them.
  const steps = GALLERY_SCRIPT.steps!.filter(
    (step) => !['askPermission', 'askQuestion', 'plan'].includes(step.kind)
  )
  const { app, win } = await launchQclod({ script: { ...GALLERY_SCRIPT, steps }, size: { width: 1280, height: 900 } })
  try {
    await expect(win.locator('[data-testid="turn-end"]').last()).toBeVisible({ timeout: 60_000 })

    /** Whether any screenful of the walk showed the selector. */
    const found = new Map<string, boolean>()
    const wanted: Record<string, string> = {
      'сравнение правки': '[data-testid="tool-diff"]',
      'вывод команды': '[data-testid="tool-stdout"]',
      'ошибки команды': '[data-testid="tool-stderr"]',
      'текст ошибки': '[data-testid="tool-error"]',
      'найденные файлы': '[data-testid="tool-matches"]',
      'результаты поиска в сети': '[data-testid="tool-results"]',
      'шаги подагента': '[data-testid="subagent-steps"]',
      'отчёт подагента': '[data-testid="subagent-report"]',
      'текст размышления': '[data-testid="thinking-text"]',
      'вложение агента': '[data-testid="attachments"]',
      'блок кода': '[data-testid="md-code"]',
      'картинка человека': '[data-testid="row-user-image"]',
      'пересказ сжатия': '.row-compaction-summary'
    }
    const walked = await walk(win, 'gallery-detail', async (page) => {
      await openAllInView(page)
      for (const [what, selector] of Object.entries(wanted)) {
        if (found.get(what)) continue
        found.set(what, (await page.locator(selector).count()) > 0)
      }
      // A terminal's colour codes are noise as text.
      const escapes = await page.evaluate(
        () => document.querySelector<HTMLElement>('[data-testid="ribbon"]')!.innerText.includes('\u001b[')
      )
      expect.soft(escapes, 'управляющие последовательности терминала в тексте').toBe(false)
    })
    expect(walked.empty, 'пустые строки').toEqual([])
    expect(walked.unknown, 'строки «неизвестное событие»').toBe(0)
    for (const what of Object.keys(wanted)) expect.soft(found.get(what), what).toBe(true)
  } finally {
    await app.close()
  }
})
