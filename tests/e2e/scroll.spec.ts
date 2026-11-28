import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shot } from './helpers/shot'

/**
 * 1.0.3: the ribbon while the agent works. Scrolled up, it stands still — no
 * jump to the top, no yank back down — and «↓ К новым» says how much came;
 * at the bottom it follows the stream.
 */
async function launch(script: unknown): Promise<{ app: ElectronApplication; profile: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'qclod-scroll-'))
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, QCLOD_USER_DATA: profile, QCLOD_FAKE_SDK_SCRIPT: JSON.stringify(script) } as Record<string, string>
  })
  return { app, profile }
}

async function close(app: ElectronApplication, profile: string): Promise<void> {
  await app.close().catch(() => undefined)
  rmSync(profile, { recursive: true, force: true })
}

const LONG = 'Длинная строка ответа, чтобы абзац занимал несколько строк в ленте и высота строк была разной. '.repeat(4)

/** A history to scroll through, then a long turn: text pouring in, tool calls between. */
function streamingScript(): unknown {
  const history = Array.from({ length: 60 }, (_, i) =>
    i % 3 === 0
      ? { kind: 'tool', name: 'Read', input: { file_path: `src/файл-${i}.ts` }, result: 'ок' }
      : { kind: 'text', text: `реплика ${i}. ${i % 2 === 0 ? LONG : ''}` }
  )
  const work = Array.from({ length: 40 }, (_, i) => [
    { kind: 'textStream', pieces: Array.from({ length: 12 }, (_, j) => `кусок ${i}.${j} ${j % 4 === 0 ? LONG : ''}`), pauseMs: 25 },
    { kind: 'tool', name: 'Bash', input: { command: `echo ${i}` }, result: `строка ${i}\n`.repeat(3), pauseMs: 60 }
  ]).flat()
  return { steps: [...history, ...work] }
}

/** scrollTop over `ms`, every animation frame. */
async function watchTop(ribbon: ReturnType<Page['locator']>, ms: number): Promise<number[]> {
  return ribbon.evaluate(
    (el, ms) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const end = performance.now() + ms
        const tick = (): void => {
          seen.push(el.scrollTop)
          if (performance.now() < end) requestAnimationFrame(tick)
          else resolve(seen)
        }
        tick()
      }),
    ms
  )
}

const gap = (el: Element): number => el.scrollHeight - el.clientHeight - el.scrollTop

test('мелкие шаги колеса (тачпад) во время потока: лента не возвращается вниз', async () => {
  const { app, profile } = await launch(streamingScript())
  try {
    const win = await app.firstWindow()
    const ribbon = win.locator('[data-testid="ribbon"]')
    await expect(ribbon).toContainText('кусок 1.', { timeout: 30000 })
    const box = (await ribbon.boundingBox())!
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    // Before 1.0.3 every 15 px up was undone by the next piece of the stream.
    for (let i = 0; i < 40; i++) {
      await win.mouse.wheel(0, -15)
      await win.waitForTimeout(16)
    }
    await win.waitForTimeout(150)
    const start = await ribbon.evaluate((el) => el.scrollTop)
    expect(await ribbon.evaluate(gap)).toBeGreaterThan(300)
    const tops = await watchTop(ribbon, 1500)
    expect(Math.max(...tops.map((t) => Math.abs(t - start)))).toBeLessThan(30)
  } finally {
    await close(app, profile)
  }
})

test('прокрутка вверх во время потока: лента стоит, вверх не прыгает; «↓ К новым» с числом; вниз — снова липнет', async () => {
  const { app, profile } = await launch(streamingScript())
  try {
    const win = await app.firstWindow()
    const ribbon = win.locator('[data-testid="ribbon"]')
    await expect(ribbon).toContainText('кусок 1.', { timeout: 30000 })
    // Following the stream: at the bottom.
    await expect.poll(() => ribbon.evaluate(gap), { timeout: 5000 }).toBeLessThan(40)

    // The person scrolls up with the wheel, as a person does, while it pours in.
    const box = (await ribbon.boundingBox())!
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 6; i++) {
      await win.mouse.wheel(0, -300)
      await win.waitForTimeout(40)
    }
    await win.waitForTimeout(200)
    const start = await ribbon.evaluate((el) => el.scrollTop)
    expect(await ribbon.evaluate(gap)).toBeGreaterThan(600)

    const tops = await watchTop(ribbon, 2500)
    const drift = Math.max(...tops.map((t) => Math.abs(t - start)))
    // It stands: no yank back down, no jump towards the top.
    expect(drift).toBeLessThan(30)
    expect(Math.min(...tops)).toBeGreaterThan(start - 30)
    expect(await ribbon.evaluate(gap)).toBeGreaterThan(600)

    const jump = win.locator('[data-testid="ribbon-jump"]')
    await expect(jump).toBeVisible()
    await expect(jump).toContainText('К новым')
    await expect.poll(async () => Number((await jump.getAttribute('data-count')) ?? '0'), { timeout: 5000 }).toBeGreaterThan(0)
    await shot(win, 'ribbon-jump')

    // The button: down to the newest, and following again.
    await jump.click()
    await expect.poll(() => ribbon.evaluate(gap), { timeout: 5000 }).toBeLessThan(40)
    await expect(jump).toBeHidden()
    await win.waitForTimeout(800)
    expect(await ribbon.evaluate(gap)).toBeLessThan(40)

    // Up again, then down to the end by hand: following again too.
    await win.mouse.wheel(0, -900)
    await win.waitForTimeout(300)
    await expect(jump).toBeVisible()
    await ribbon.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await expect(jump).toBeHidden({ timeout: 5000 })
    await win.waitForTimeout(800)
    expect(await ribbon.evaluate(gap)).toBeLessThan(40)
  } finally {
    await close(app, profile)
  }
})
