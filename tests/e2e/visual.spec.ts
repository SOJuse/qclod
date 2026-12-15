import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchQclod } from './helpers/launch'
import { asMac } from './helpers/macBar'
import { skipOnCi } from './helpers/platform'
import { GALLERY_SCRIPT } from '../fixtures/gallery.mjs'

/**
 * Pixel baselines of the main screens, per system (docs/DEVELOPMENT.md,
 * «Картинки-эталоны»). Three sets, by playwright.config.ts:
 *   visual            the real window here: __screenshots__/win32 or /darwin
 *   visual-mac-look   the Mac's look on Windows (QCLOD_LOOK_PLATFORM), only the
 *                     tests tagged @mac-look: __screenshots__/win32-as-darwin
 *
 *   npm run test:visual          compare
 *   npm run test:visual:update   redraw the baselines of this machine's sets
 *
 * Fixed: the page is 1280×800 at one image pixel per CSS pixel, the data is
 * the fake SDK's, the folders have fixed names, animations are off and the
 * caret hidden (playwright.config.ts). There is no fake clock in the app, so
 * nothing here shows a time of day or «N минут назад»; what still differs from
 * machine to machine (full paths, the version) is masked — VOLATILE.
 */
const SIZE = { width: 1280, height: 800 }

/** One device pixel per CSS pixel and grey text edges: the same picture on a 150% laptop and on a runner. */
const ARGS = ['--force-device-scale-factor=1', '--disable-lcd-text']

/** Text that is the machine's, not the app's: covered in every shot. */
const VOLATILE = [
  '.empty-tab-folder',
  '.chat-header-cwd',
  '[data-testid="tool-cwd"]',
  '.settings-version',
  '[data-testid="setting-agentPath"]',
  '[data-testid="turn-end"]'
]

/** Every section of the settings, by its id in the registry; «Голос» exists on Windows only. */
const SETTINGS = ['window', 'notifications', 'agent', 'autonomy', 'permissions', 'vpn', 'voice', 'accounts', 'servers', 'about']

const macLook = (): boolean => test.info().project.name === 'visual-mac-look'
/** The system the window believes it is on. */
const shown = (): string => (macLook() ? 'darwin' : process.platform)

// No baselines for this set yet (the design is still moving): skipped with the
// way to make them, not failed. CI makes them itself (ci.yml, «visual»).
test.beforeEach(({}, info) => {
  const dir = dirname(info.snapshotPath('x.png'))
  const updating = info.config.updateSnapshots === 'all' || info.config.updateSnapshots === 'changed'
  test.skip(!existsSync(dir) && !updating, `эталонов ещё нет (${dir}): npm run test:visual:update`)
})

const made: string[] = []
test.afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
})

interface Tab {
  title: string
  /** The project's folder name; made inside the profile. */
  folder: string
}

/** A profile of our own with these chats, each in a folder of a fixed name. */
function profileWith(tabs: Tab[], files: Record<string, unknown> = {}): { profile: string; folders: string[] } {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'qclod-visual-')))
  made.push(profile)
  const folders = tabs.map((t) => join(profile, 'проекты', t.folder))
  for (const dir of new Set(folders)) mkdirSync(dir, { recursive: true })
  const saved = tabs.map((t, i) => ({ id: `v${i + 1}`, cwd: folders[i], title: t.title, overrides: {} }))
  writeFileSync(join(profile, 'tabs.json'), JSON.stringify(saved), 'utf8')
  for (const [name, body] of Object.entries(files)) writeFileSync(join(profile, name), JSON.stringify(body), 'utf8')
  return { profile, folders }
}

const ONE_CHAT: Tab[] = [{ title: 'Вход по ссылке', folder: 'qclod' }]

interface Open {
  tabs?: Tab[]
  script?: unknown
  env?: Record<string, string>
  files?: Record<string, unknown>
  /** A profile made by the test itself (the setup screen); `tabs` and `files` are not used then. */
  profile?: string
}

async function open(opts: Open = {}): Promise<{ app: ElectronApplication; win: Page; folders: string[] }> {
  const own = opts.profile ? { profile: opts.profile, folders: [] } : profileWith(opts.tabs ?? ONE_CHAT, opts.files)
  const { app, win } = await launchQclod({
    size: SIZE,
    args: ARGS,
    ...(macLook() ? { look: 'darwin' as const } : {}),
    ...(opts.script !== undefined ? { script: opts.script } : {}),
    env: {
      QCLOD_USER_DATA: own.profile,
      QCLOD_FAKE_SHELL: '1',
      // Never this machine's network, proxy settings or video card.
      QCLOD_FAKE_VPN: '1',
      QCLOD_FAKE_SYSPROXY: '{}',
      QCLOD_FAKE_NVIDIA: 'none',
      ...opts.env
    }
  })
  try {
    await pageSize(app, win)
    // The Mac's look on Windows: the traffic lights are drawn in, so the bar is seen whole.
    if (macLook()) await asMac(win, true)
    return { app, win, folders: own.folders }
  } catch (err) {
    await app.close().catch(() => undefined)
    throw err
  }
}

/**
 * The page is 1280×800 whatever the screen is. A runner's screen is 1024 wide
 * and macOS keeps a window on it, so where the window cannot be that big the
 * page's size is set through the debugger instead.
 */
async function pageSize(app: ElectronApplication, win: Page): Promise<void> {
  const inner = (): Promise<{ width: number; height: number }> =>
    win.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setContentSize(s.width, s.height), SIZE)
  await win.waitForTimeout(200)
  const now = await inner()
  if (now.width !== SIZE.width || now.height !== SIZE.height) await win.setViewportSize(SIZE)
  await expect.poll(inner, { message: `страница не стала ${SIZE.width}×${SIZE.height}` }).toEqual(SIZE)
}

/** Fonts in, the last layout and fade-in over. */
async function settle(win: Page): Promise<void> {
  await win.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))))
  })
  await win.waitForTimeout(450)
}

/** Compares the page (or one part of it) with its baseline. */
async function snap(win: Page, name: string, opts: { part?: Locator; mask?: Locator[] } = {}): Promise<void> {
  await settle(win)
  // Only what is on top is covered: a mask drawn for a path under an open sheet would hide the sheet itself.
  const seen: Locator[] = []
  for (const sel of VOLATILE) {
    for (const one of await win.locator(sel).all()) {
      const onTop = await one
        .evaluate((el) => {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) return false
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return hit !== null && (el === hit || el.contains(hit) || hit.contains(el))
        })
        .catch(() => false)
      if (onTop) seen.push(one)
    }
  }
  const mask = [...seen, ...(opts.mask ?? [])]
  await expect(opts.part ?? win).toHaveScreenshot(`${name}.png`, { mask })
}

/** ⌘ where the window believes it is a Mac (also on Windows, under the look seam), Ctrl elsewhere. */
const mod = (key: string): string => `${shown() === 'darwin' ? 'Meta' : 'Control'}+${key}`

async function send(win: Page, text: string): Promise<void> {
  const input = win.locator('[data-testid="composer-input"]')
  await input.click()
  await input.fill(text)
  await input.press('Enter')
}

test('пустой чат @mac-look', async () => {
  const { app, win } = await open()
  try {
    await expect(win.locator('[data-testid="empty-tab"]')).toBeVisible({ timeout: 15000 })
    await snap(win, 'empty-chat')
    await snap(win, 'title-bar', { part: win.locator('[data-testid="title-bar"]') })
  } finally {
    await app.close()
  }
})

test('галерея ленты: начало и конец', async () => {
  test.setTimeout(180_000)
  if (!GALLERY_SCRIPT?.steps?.length) {
    throw new Error('нет сценария `gallery`: tests/fixtures/gallery.mjs должен экспортировать GALLERY_SCRIPT со steps')
  }
  // Without the cards that wait for an answer: those have their own shots below.
  const steps = GALLERY_SCRIPT.steps.filter((step) => !['askPermission', 'askQuestion', 'plan'].includes(step.kind))
  const { app, win } = await open({ script: { ...GALLERY_SCRIPT, steps } })
  try {
    await expect(win.locator('[data-testid="turn-end"]').last()).toBeVisible({ timeout: 60_000 })
    // The background agent reports after the turn's result.
    await win.waitForTimeout(1500)
    await snap(win, 'gallery-end')
    await win.evaluate(() => {
      document.querySelector<HTMLElement>('[data-testid="ribbon"]')!.scrollTop = 0
    })
    await snap(win, 'gallery-top')
  } finally {
    await app.close()
  }
})

test('боковая панель с несколькими проектами @mac-look', async () => {
  const tabs: Tab[] = [
    { title: 'Вход по ссылке', folder: 'qclod' },
    { title: 'Тёмная тема', folder: 'qclod' },
    { title: 'Вёрстка главной', folder: 'сайт' },
    { title: 'Разобрать заметки за ноябрь и собрать из них план', folder: 'заметки' }
  ]
  const { app, win } = await open({ tabs })
  try {
    await expect(win.locator('[data-testid="project"]')).toHaveCount(3, { timeout: 15000 })
    await snap(win, 'sidebar', { part: win.locator('[data-testid="sidebar"]') })
    await snap(win, 'sidebar-window')
  } finally {
    await app.close()
  }
})

for (const id of SETTINGS) {
  test(`настройки: ${id} @mac-look`, async () => {
    test.skip(id === 'voice' && shown() !== 'win32', 'раздел «Голос» есть только на Windows (G11)')
    // The section draws what this machine has: its video card, its downloaded models.
    if (id === 'voice') skipOnCi('раздел «Голос» показывает железо машины — эталон сверяется только локально')
    const { app, win } = await open()
    try {
      await win.locator('[data-testid="open-settings"]').click()
      const nav = win.locator(`[data-testid="settings-nav-${id}"]`)
      await expect(nav, `раздела «${id}» нет в настройках: поправьте SETTINGS в visual.spec.ts`).toBeVisible()
      await nav.click()
      await snap(win, `settings-${id}`)
    } finally {
      await app.close()
    }
  })
}

test('палитра действий @mac-look', async () => {
  const { app, win } = await open()
  try {
    await win.locator('[data-testid="composer-input"]').click()
    await win.keyboard.press(mod('k'))
    await win.keyboard.press('ArrowDown')
    await expect(win.locator('.action-palette-item.is-selected')).toHaveCount(1)
    await snap(win, 'palette')
  } finally {
    await app.close()
  }
})

test('карточка разрешения', async () => {
  const script = {
    steps: [],
    turns: [[{ kind: 'text', text: 'сейчас запущу тесты' }, { kind: 'askPermission', name: 'Bash', input: { command: 'npm test' } }]]
  }
  const { app, win } = await open({ script })
  try {
    await send(win, 'прогони тесты')
    await expect(win.locator('[data-testid="pinned-card"] [data-testid="permission-allow"]')).toBeVisible({ timeout: 15000 })
    await snap(win, 'card-permission')
  } finally {
    await app.close()
  }
})

test('карточка вопроса', async () => {
  const script = { steps: [{ kind: 'askQuestion', question: 'Какой вариант панели?', options: ['Справа', 'Снизу'] }] }
  const { app, win } = await open({ script })
  try {
    await expect(win.locator('[data-testid="question-card"]')).toBeVisible({ timeout: 15000 })
    await snap(win, 'card-question')
  } finally {
    await app.close()
  }
})

test('карточка плана', async () => {
  const script = {
    steps: [{ kind: 'plan', plan: 'Разобрать auth.ts на три модуля и перенести тесты' }],
    init: { permissionMode: 'plan', claudeCodeVersion: '2.1.317' }
  }
  const { app, win } = await open({ script })
  try {
    await expect(win.locator('[data-testid="plan-card"]')).toBeVisible({ timeout: 15000 })
    await snap(win, 'card-plan')
  } finally {
    await app.close()
  }
})

test('доска агентов', async () => {
  // All finished: a working agent's card counts its seconds.
  const names = ['Обзор модулей вставки', 'Проверка типов', 'Сборка renderer и main', 'Прогон юнит-тестов', 'Сверка текстов']
  const steps = [
    ...names.map((name, i) => ({
      kind: 'backgroundAgent',
      name,
      agentType: i % 2 === 0 ? 'Explore' : 'general-purpose',
      agentId: `a00000000000000${(i + 16).toString(16)}`,
      pauseMs: 80,
      progress: [{ tokens: 4000 + i * 900, toolUses: 2 + i, durationMs: 3000 + i * 500, lastTool: 'Read' }],
      finish:
        i === 3
          ? { status: 'failed', summary: 'Тесты не запустились: нет vitest.config', tokens: 3000, toolUses: 2, durationMs: 4000 }
          : { status: 'completed', summary: `Готово: ${name.toLowerCase()} — без замечаний.`, tokens: 9000 + i * 1300, toolUses: 4 + i, durationMs: 12000 + i * 2100 }
    })),
    { kind: 'text', text: 'Запустил агентов.' }
  ]
  const { app, win } = await open({ script: { steps } })
  try {
    await expect(win.locator('[data-testid="ribbon"]:visible')).toContainText('Запустил агентов.', { timeout: 20000 })
    await win.locator('[data-testid="open-agents"]:visible').click()
    const layer = win.locator('[data-testid="pane-layer"]:visible')
    await expect(layer.locator('[data-testid="agent-card"]')).toHaveCount(names.length)
    await expect(layer.locator('[data-testid="agents-group"][data-group="problem"]')).toHaveCount(1, { timeout: 15000 })
    await expect(layer.locator('[data-testid="agents-group"][data-group="running"]')).toHaveCount(0, { timeout: 15000 })
    await snap(win, 'agents-board')
  } finally {
    await app.close()
  }
})

test('слой Git', async () => {
  const author = {
    GIT_AUTHOR_NAME: 'Тест',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'Тест',
    GIT_COMMITTER_EMAIL: 't@example.com'
  }
  const { profile, folders } = profileWith(ONE_CHAT)
  const project = folders[0]!
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: project, env: { ...process.env, ...author }, encoding: 'utf8' })
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(project, 'one.ts'), 'const one = 1\n')
  writeFileSync(join(project, 'two.ts'), 'const two = 2\n')
  git('add', '-A')
  git('commit', '-qm', 'first')
  writeFileSync(join(project, 'one.ts'), 'const one = 11\n')
  writeFileSync(join(project, 'two.ts'), 'const two = 22\n')
  writeFileSync(join(project, 'new.ts'), 'const added = true\n')

  const { app, win } = await open({ profile, env: author, script: { steps: [{ kind: 'text', text: 'Готово' }] } })
  try {
    await expect(win.locator('[data-testid="git-badge"]')).toHaveText('3', { timeout: 15000 })
    await win.locator('[data-testid="git-open"]').click()
    await expect(win.locator('[data-testid="git-file"]')).toHaveCount(3)
    await win.locator('[data-testid="git-file"][data-path="one.ts"] .git-file-open').click()
    await expect(win.locator('[data-testid="diff-viewer"] .diff-line.is-add')).toContainText('const one = 11')
    await snap(win, 'git-layer')
  } finally {
    await app.close()
  }
})

test('панель терминала открыта', async () => {
  const { app, win } = await open()
  try {
    await win.locator('[data-testid="open-terminal"]').click()
    const drawer = win.locator('[data-testid="terminal-drawer"]')
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('.xterm-helper-textarea')).toBeFocused({ timeout: 15000 })
    // The shell's own text (prompt, path, machine name) is not ours to compare: the frame is.
    await snap(win, 'terminal-open', { mask: [drawer.locator('.xterm')] })
  } finally {
    await app.close()
  }
})

test('экран установки @mac-look', async () => {
  // The screen lists what the machine has to install Claude Code with (winget, npm): the runner's differs.
  skipOnCi('экран установки показывает, что есть на машине, — эталон сверяется только локально')
  // An agent path that names a file that is not there: a machine without Claude Code.
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'qclod-visual-')))
  made.push(profile)
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ agentPath: join(profile, 'нет', 'claude.exe') }), 'utf8')
  const { app, win } = await open({
    profile,
    env: { QCLOD_FAKE_INSTALL: JSON.stringify({ methods: ['winget'], results: [] }) }
  })
  try {
    await expect(win.locator('[data-testid="setup-step-agent"]')).toBeVisible({ timeout: 20000 })
    // Windows offers a button; a Mac shows the command for Terminal.
    if (shown() === 'win32') await expect(win.locator('[data-testid="setup-install"]')).toBeVisible({ timeout: 20000 })
    await snap(win, 'setup')
  } finally {
    await app.close()
  }
})
