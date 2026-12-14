import { test, expect, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchQclod, SIDEBAR_PAST } from './helpers/launch'
import { shot } from './helpers/shot'
import { resumedSession, writeTranscript } from '../fixtures/transcript.mjs'

/*
 * Stage 4 end to end on the fake SDK (task 17): the agents layer over a
 * pane's ribbon — the live graph, the timeline, a subagent's own ribbon,
 * writing to it through the main agent, stopping it, the task manager and
 * the graph of a past conversation.
 */

const read = (file: string) => ({ kind: 'tool', name: 'Read', input: { file_path: file }, result: 'ок' })

/** Two agents that are done and one that keeps working (it holds the turn). */
const THREE = [
  {
    kind: 'subagent',
    name: 'Обзор вставки',
    agentType: 'Explore',
    agentId: 'a0000000000000001',
    prompt: 'Найди, где падает вставка из буфера',
    model: 'claude-haiku-5-5',
    steps: [{ kind: 'text', text: 'Смотрю обработчик onPaste.' }, read('src/paste.ts')],
    stats: { totalTokens: 18000, totalDurationMs: 42000, totalToolUseCount: 7 },
    report: 'Вставка падает в onPaste: пустой clipboardData.'
  },
  {
    kind: 'subagent',
    name: 'Прогон тестов',
    agentId: 'a0000000000000002',
    steps: [{ kind: 'tool', name: 'Bash', input: { command: 'npm test' }, result: '12 passed' }],
    stats: { totalTokens: 9000, totalDurationMs: 21000, totalToolUseCount: 2 },
    report: 'Все тесты зелёные.'
  },
  {
    kind: 'subagent',
    name: 'Правка onPaste',
    agentId: 'a0000000000000003',
    steps: [read('src/paste.ts')],
    progress: [{ tokens: 4000, toolUses: 1, durationMs: 3000, lastTool: 'Read' }],
    holdMs: 60000
  }
]

const openAgents = (win: Page): Locator => win.locator('[data-testid="open-agents"]:visible')
const layer = (win: Page): Locator => win.locator('[data-testid="pane-layer"]:visible')
/** The board's cards (the default view). */
const nodes = (win: Page): Locator => layer(win).locator('[data-testid="agent-card"]')
const node = (win: Page, name: string): Locator => nodes(win).filter({ hasText: name })
/** The graph's boxes (only when agents nest). */
const graphNode = (win: Page, name: string): Locator => layer(win).locator('[data-testid="agent-node"]').filter({ hasText: name })
const group = (win: Page, key: string): Locator => layer(win).locator(`[data-testid="agents-group"][data-group="${key}"]`)

/** The animation on a card's or node's glow (::after): «agent-breathe» while it works, «none» otherwise. */
function glow(target: Locator): Promise<string> {
  return target.evaluate((el) => getComputedStyle(el, '::after').animationName)
}

/** An agent that starts an agent: the graph is offered then. */
const NESTED = [
  {
    kind: 'subagent',
    name: 'Разбор вставки',
    agentType: 'Explore',
    agentId: 'a0000000000000010',
    steps: [
      {
        kind: 'subagent',
        name: 'Чтение буфера',
        agentId: 'a0000000000000011',
        steps: [read('src/clipboard.ts')],
        holdMs: 60000
      }
    ]
  }
]

test('кнопка «Агенты» открывает доску; три сабагента — три карточки по группам; работающий дышит, законченный нет', async () => {
  const { app, win } = await launchQclod({ script: { steps: THREE } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    await expect(layer(win).locator('[data-testid="agent-board"]')).toBeVisible()
    await expect(nodes(win)).toHaveCount(3)
    await expect(layer(win).locator('[data-testid="agents-count"]')).toHaveText(/^Готово 2 из 3 · работают 1/)
    await expect(layer(win).locator('[data-testid="agents-progress"]')).toHaveAttribute('aria-valuenow', '2')
    // No agent started another: no graph to offer.
    await expect(layer(win).locator('[data-testid="agents-view-board"]')).toHaveAttribute('aria-selected', 'true')
    await expect(layer(win).locator('[data-testid="agents-view-graph"]')).toHaveCount(0)

    const running = node(win, 'Правка onPaste')
    const done = node(win, 'Обзор вставки')
    await expect(group(win, 'running').locator('[data-testid="agent-card"]')).toHaveCount(1)
    await expect(group(win, 'done').locator('[data-testid="agent-card"]')).toHaveCount(2)
    await expect(group(win, 'problem')).toHaveCount(0)
    await expect(running).toHaveAttribute('data-state', 'running')
    // Its last call, with what it was called on.
    await expect(running.locator('[data-testid="agent-card-now"]')).toHaveText('сейчас: Read paste.ts')
    await expect(done).toHaveAttribute('data-state', 'done')
    // A finished one: the first line of what it wrote back, its tokens.
    await expect(done.locator('[data-testid="agent-card-now"]')).toHaveText('Вставка падает в onPaste: пустой clipboardData.')
    await expect(done).toContainText('18k токенов')
    await expect(done).toContainText('Explore')
    expect(await glow(running)).toBe('agent-breathe')
    expect(await glow(done)).toBe('none')
    // «Стоп» only where an agent works; the buttons name their agent.
    await expect(running.getByRole('button', { name: 'Остановить агента general-purpose «Правка onPaste»' })).toBeVisible()
    await expect(done.locator('[data-testid="agent-card-stop"]')).toHaveCount(0)
    await expect(done.getByRole('button', { name: 'Лента агента Explore «Обзор вставки»' })).toBeVisible()

    // The pinned cards and the input stay in view under the layer.
    await expect(win.locator('[data-testid="composer-input"]:visible')).toBeVisible()
    await win.keyboard.press('Escape')
    await expect(layer(win)).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('переключатель «Таймлайн» показывает полосы; выбор вида переживает перезагрузку окна', async () => {
  const { app, win } = await launchQclod({ script: { steps: THREE } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    await layer(win).locator('[data-testid="agents-view-timeline"]').click()
    const rows = layer(win).locator('[data-testid="agent-row"]')
    await expect(rows).toHaveCount(3)
    await expect(rows.filter({ hasText: 'Правка onPaste' })).toHaveAttribute('data-state', 'running')

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload())
    await win.waitForLoadState('domcontentloaded')
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    await expect(layer(win).locator('[data-testid="agents-view-timeline"]')).toHaveAttribute('aria-selected', 'true')
    await expect(layer(win).locator('[data-testid="agent-row"]')).toHaveCount(3)
  } finally {
    await app.close()
  }
})

test('клик по карточке открывает ленту сабагента с его текстом и задачей; «← Все агенты» возвращает к доске', async () => {
  const { app, win } = await launchQclod({ script: { steps: THREE } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    await node(win, 'Обзор вставки').click()

    const view = layer(win).locator('[data-testid="agent-view"]')
    await expect(view).toBeVisible()
    await expect(view).toContainText('Explore')
    await expect(view).toContainText('Обзор вставки')
    await expect(view).toContainText('Смотрю обработчик onPaste.')
    await expect(view).toContainText('claude-haiku-5-5')
    // Only its own: the neighbour's words are not here.
    await expect(view).not.toContainText('npm test')
    // What the main agent asked of it, folded under the head.
    await view.locator('.agent-prompt summary').click()
    await expect(view.locator('.agent-prompt')).toContainText('Найди, где падает вставка из буфера')
    // Its own input stands where the chat's did.
    await expect(win.locator('[data-testid="agent-composer-input"]:visible')).toBeVisible()
    await expect(win.locator('[data-testid="composer-input"]:visible')).toHaveCount(0)

    await view.getByRole('button', { name: 'Назад ко всем агентам' }).click()
    await expect(layer(win).locator('[data-testid="agent-board"]')).toBeVisible()
    // The focus is back on the card the ribbon was opened from.
    await expect(node(win, 'Обзор вставки')).toBeFocused()
    await expect(win.locator('[data-testid="composer-input"]:visible')).toBeVisible()

    // The keyboard: the arrows move over the cards, Enter opens the ribbon, Esc closes the layer.
    await win.keyboard.press('ArrowRight')
    await expect(node(win, 'Прогон тестов')).toBeFocused()
    await win.keyboard.press('Enter')
    await expect(view).toBeVisible()
    await expect(view).toContainText('Прогон тестов')
    await view.getByRole('button', { name: 'Назад ко всем агентам' }).click()
    await expect(node(win, 'Прогон тестов')).toBeFocused()
    await win.keyboard.press('Escape')
    await expect(layer(win)).toHaveCount(0)
    await expect(openAgents(win)).toBeFocused()
  } finally {
    await app.close()
  }
})

test('написать законченному агенту: «передано», узел снова работает, «запуск 2»', async () => {
  const { app, win } = await launchQclod({
    script: {
      steps: [THREE[0]],
      resumeHoldMs: 4000,
      // The session's own prices (lane L2): haiku at $1 per million tokens.
      modelUsage: {
        'claude-opus-5': { inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.05 },
        'claude-haiku-5-5': { inputTokens: 1_000_000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 1 }
      },
      nextTurn: [{ kind: 'text', text: 'Передал агенту.' }]
    }
  })
  try {
    await expect(openAgents(win)).toBeVisible({ timeout: 15000 })
    await expect(win.locator('[data-testid="ribbon-subagent"]')).toContainText('готов', { timeout: 15000 })
    await openAgents(win).click()
    await node(win, 'Обзор вставки').click()
    const view = layer(win).locator('[data-testid="agent-view"]')
    await expect(view).toBeVisible()
    // Its tokens priced at its own model's rate from the session's result.
    await expect(view.locator('[data-testid="agent-details"]')).toHaveText('18k токенов · ≈ $0.0180 · 7 вызовов · claude-haiku-5-5')

    const input = win.locator('[data-testid="agent-composer-input"]:visible')
    await input.fill('Добавь ещё одно предложение о тестах')
    await win.locator('[data-testid="agent-composer-send"]:visible').click()

    const message = view.locator('[data-testid="agent-message"]').filter({ hasText: 'Добавь ещё одно предложение о тестах' })
    await expect(message).toHaveAttribute('data-state', 'passed', { timeout: 15000 })
    await expect(message).toContainText('передано')
    await expect(view.locator('.agent-view-state')).toContainText('работает', { timeout: 10000 })
    await expect(view).toContainText('запуск 2')
    // Its new words land in the same ribbon, then it is done again.
    await expect(view).toContainText('продолжил: Добавь ещё одно предложение о тестах', { timeout: 15000 })
    await expect(view.locator('.agent-view-state')).toContainText('готов', { timeout: 15000 })

    // The main ribbon has the person's bubble «→ агенту …» and one graph node still.
    await view.getByRole('button', { name: 'Назад ко всем агентам' }).click()
    await expect(nodes(win)).toHaveCount(1)
    await expect(node(win, 'Обзор вставки')).toContainText('запуск 2')
    await win.keyboard.press('Escape')
    const bubble = win.locator('[data-testid="ribbon-user"]').filter({ hasText: 'Добавь ещё одно предложение о тестах' })
    await expect(bubble).toContainText('агенту Explore:')
    await expect(win.locator('[data-testid="ribbon"]:visible')).not.toContainText('Передай агенту')
  } finally {
    await app.close()
  }
})

test('«Остановить» у работающего агента: состояние «остановлен»', async () => {
  const { app, win } = await launchQclod({ script: { steps: [THREE[2], { kind: 'text', text: 'Ход главного дошёл до конца.' }] } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    await node(win, 'Правка onPaste').click()
    const view = layer(win).locator('[data-testid="agent-view"]')
    await view.locator('[data-testid="agent-stop"]').click()
    await expect(view.locator('.agent-view-state')).toContainText('остановлен', { timeout: 10000 })
    await expect(view.locator('[data-testid="agent-stop"]')).toHaveCount(0)
    await expect(view.locator('[data-testid="agent-stop-error"]')).toHaveCount(0)

    await view.getByRole('button', { name: 'Назад ко всем агентам' }).click()
    await expect(node(win, 'Правка onPaste')).toHaveAttribute('data-state', 'stopped')
    await win.keyboard.press('Escape')
    // Moved to the background first, the main agent's turn went on.
    await expect(win.locator('[data-testid="ribbon"]:visible')).toContainText('Ход главного дошёл до конца.', { timeout: 10000 })
    await expect(win.locator('[data-testid="ribbon"]:visible')).not.toContainText('не остановился')
  } finally {
    await app.close()
  }
})

test('«Стоп» на карточке доски: «Останавливаю…», карточка уходит в «Ошибка или остановлены», лента не открывается', async () => {
  const { app, win } = await launchQclod({ script: { steps: [THREE[2], { kind: 'text', text: 'Ход главного дошёл до конца.' }] } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (1)', { timeout: 15000 })
    await openAgents(win).click()
    const card = node(win, 'Правка onPaste')
    await expect(card).toHaveAttribute('data-state', 'running')
    await card.locator('[data-testid="agent-card-stop"]').click()
    await expect(group(win, 'problem').locator('[data-testid="agent-card"]')).toHaveCount(1, { timeout: 10000 })
    await expect(card).toHaveAttribute('data-state', 'stopped')
    await expect(card).toContainText('остановлен')
    await expect(card.locator('[data-testid="agent-card-stop"]')).toHaveCount(0)
    await expect(card.locator('[data-testid="agent-stop-error"]')).toHaveCount(0)
    await expect(group(win, 'running')).toHaveCount(0)
    await expect(layer(win).locator('[data-testid="agent-view"]')).toHaveCount(0)
    await expect(layer(win).locator('[data-testid="agents-count"]')).toHaveText(/^Готово 0 из 1 · остановлены 1/)
  } finally {
    await app.close()
  }
})

/** Seven agents side by side, as the main agent starts them: three done in the foreground, four in the background. */
const SEVEN = [
  {
    kind: 'backgroundAgent',
    name: 'Обзор модулей',
    agentType: 'Explore',
    agentId: 'a00000000000000b1',
    pauseMs: 150,
    finish: { status: 'completed', summary: 'Модулей 14, циклов нет.', tokens: 22000, toolUses: 9, durationMs: 31000 }
  },
  {
    kind: 'backgroundAgent',
    name: 'Проверка типов',
    agentId: 'a00000000000000b2',
    pauseMs: 150,
    finish: { status: 'failed', summary: 'tsc упал: нет файла tsconfig.json', tokens: 3000, toolUses: 2, durationMs: 4000 }
  },
  {
    kind: 'backgroundAgent',
    name: 'Сборка проекта',
    agentId: 'a00000000000000b3',
    pauseMs: 150,
    progress: [{ summary: 'Собирает renderer', tokens: 5000, toolUses: 3, durationMs: 6000, lastTool: 'Bash' }],
    finish: null
  },
  {
    kind: 'backgroundAgent',
    name: 'Наблюдение за логами',
    agentType: 'general-purpose',
    agentId: 'a00000000000000b4',
    pauseMs: 150,
    progress: [{ tokens: 1000, toolUses: 1, durationMs: 2000, lastTool: 'Read' }],
    finish: null
  },
  THREE[0],
  THREE[1],
  {
    kind: 'subagent',
    name: 'Поиск дублей',
    agentType: 'Explore',
    agentId: 'a0000000000000004',
    steps: [{ kind: 'tool', name: 'Grep', input: { pattern: 'onPaste' }, result: '3 файла' }],
    stats: { totalTokens: 12000, totalDurationMs: 15000, totalToolUseCount: 4 },
    report: '**Дублей нет.**\nonPaste объявлен один раз.'
  },
  { kind: 'text', text: 'Запустил семерых.' }
]

test('доска при семи агентах: группы, «сейчас:», прогресс; клик по карточке — лента; «Граф» не предлагается', async () => {
  const { app, win } = await launchQclod({ script: { steps: SEVEN } })
  try {
    await expect(win.locator('[data-testid="ribbon"]:visible')).toContainText('Запустил семерых.', { timeout: 20000 })
    await openAgents(win).click()
    await expect(nodes(win)).toHaveCount(7)
    await expect(group(win, 'running').locator('[data-testid="agent-card"]')).toHaveCount(2, { timeout: 15000 })
    await expect(group(win, 'done').locator('[data-testid="agent-card"]')).toHaveCount(4)
    await expect(group(win, 'problem').locator('[data-testid="agent-card"]')).toHaveCount(1)
    await expect(layer(win).locator('.agent-group-title')).toHaveText(['Работают2', 'Готовы4', 'Ошибка или остановлены1'])
    await expect(layer(win).locator('[data-testid="agents-count"]')).toHaveText(/^Готово 4 из 7 · работают 2 · ошибка 1/)
    await expect(layer(win).locator('[data-testid="agents-view-graph"]')).toHaveCount(0)

    await expect(node(win, 'Сборка проекта').locator('[data-testid="agent-card-now"]')).toHaveText('сейчас: Собирает renderer')
    await expect(node(win, 'Сборка проекта')).toContainText('фон')
    await expect(node(win, 'Поиск дублей').locator('[data-testid="agent-card-now"]')).toHaveText('Дублей нет.')
    await expect(node(win, 'Проверка типов').locator('[data-testid="agent-card-now"]')).toHaveText('tsc упал: нет файла tsconfig.json')
    await expect(node(win, 'Проверка типов')).toContainText('ошибка')

    // The working one's time ticks.
    const time = node(win, 'Сборка проекта').locator('[data-testid="agent-card-time"]')
    const before = await time.textContent()
    await expect(time).not.toHaveText(before ?? '', { timeout: 4000 })

    await node(win, 'Поиск дублей').locator('.agent-card-task').click()
    const view = layer(win).locator('[data-testid="agent-view"]')
    await expect(view).toBeVisible()
    await expect(view).toContainText('Поиск дублей')
  } finally {
    await app.close()
  }
})

test('вложенные агенты: «из …» на карточке, вкладка «Граф» с живыми связями', async () => {
  const { app, win } = await launchQclod({ script: { steps: NESTED } })
  try {
    await expect(openAgents(win)).toHaveText('Агенты (2)', { timeout: 15000 })
    await openAgents(win).click()
    await expect(nodes(win)).toHaveCount(2)
    await expect(node(win, 'Чтение буфера')).toContainText('из Explore')
    await expect(node(win, 'Чтение буфера').locator('[data-testid="agent-card-now"]')).toHaveText('сейчас: Read clipboard.ts')
    await layer(win).locator('[data-testid="agents-view-graph"]').click()
    await expect(layer(win).locator('[data-testid="agent-graph"]')).toBeVisible()
    await expect(graphNode(win, 'Чтение буфера')).toHaveAttribute('data-state', 'running')
    expect(await glow(graphNode(win, 'Чтение буфера'))).toBe('agent-breathe')
    await expect(layer(win).locator('.agent-edge.is-live')).toHaveCount(2)
  } finally {
    await app.close()
  }
})

test('прошлый разговор с подагентом Explore (фикстура resumedSession) — карточка на доске и строка в таймлайне', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'qclod-config-'))
  const sessionId = '0f0e0d0c-0b0a-4908-8706-050403020100'
  const session = resumedSession(sessionId, process.cwd())
  writeTranscript(configDir, process.cwd(), sessionId, session.lines, session.subagents)
  const DAY = 24 * 60 * 60 * 1000
  const { app, win } = await launchQclod({
    script: { steps: [] },
    // 1.1.0: opened from the sidebar's past rows, which are off by default.
    settings: SIDEBAR_PAST,
    env: {
      CLAUDE_CONFIG_DIR: configDir,
      QCLOD_FAKE_HISTORY: JSON.stringify({
        sessions: [
          { sessionId, summary: 'Почему падает вставка', lastModified: Date.now() - DAY, firstPrompt: 'найди, где падает вставка' }
        ]
      })
    }
  })
  try {
    await win.locator('[data-testid="sidebar-session"]').first().click()
    await expect(win.locator('[data-testid="tab"]')).toHaveCount(2, { timeout: 15000 })
    await expect(win.locator('[data-testid="ribbon"]:visible')).toContainText('смотрю', { timeout: 15000 })

    await openAgents(win).click()
    const explore = node(win, 'Обзор вставки')
    await expect(explore).toHaveCount(1)
    await expect(explore).toContainText('Обзор вставки')
    await expect(explore).toHaveAttribute('data-state', 'done')
    await expect(group(win, 'done')).toContainText('Готовы')
    await expect(layer(win).locator('[data-testid="agents-count"]')).toHaveText(/^Готово 2 из 4 · ошибка 1 · остановлены 1/)
    await expect(group(win, 'problem').locator('[data-testid="agent-card"]')).toHaveCount(2)

    await layer(win).locator('[data-testid="agents-view-timeline"]').click()
    const row = layer(win).locator('[data-testid="agent-row"]').filter({ hasText: 'Обзор вставки' })
    await expect(row).toHaveCount(1)
    // The transcript's line times place it on the scale: a bar of its own length.
    const bar = await row.locator('.agent-bar').boundingBox()
    expect(bar!.width).toBeGreaterThan(2)
  } finally {
    await app.close()
    rmSync(configDir, { recursive: true, force: true })
  }
})

test('emulateMedia reducedMotion: reduce — у карточки и узла animation-name none', async () => {
  const { app, win } = await launchQclod({ script: { steps: NESTED } })
  try {
    await win.emulateMedia({ reducedMotion: 'reduce' })
    await expect(openAgents(win)).toHaveText('Агенты (2)', { timeout: 15000 })
    await openAgents(win).click()
    const running = node(win, 'Чтение буфера')
    await expect(running).toHaveAttribute('data-state', 'running')
    expect(await glow(running)).toBe('none')
    // The meaning is still there in words.
    await expect(group(win, 'running')).toContainText('Работают')
    await expect(running).toContainText('сейчас:')

    await layer(win).locator('[data-testid="agents-view-graph"]').click()
    const box = graphNode(win, 'Чтение буфера')
    expect(await glow(box)).toBe('none')
    const edge = layer(win).locator('.agent-edge.is-live').first()
    expect(await edge.evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await expect(box).toContainText('работает')
  } finally {
    await app.close()
  }
})

test('диспетчер задач: фоновый агент и фоновая команда в одном списке, «Открыть ленту» открывает слой на этом агенте', async () => {
  const { app, win } = await launchQclod({
    script: {
      steps: [],
      nextTurn: [
        {
          kind: 'backgroundAgent',
          name: 'Обзор модулей',
          agentType: 'Explore',
          agentId: 'a00000000000000bg',
          progress: [{ summary: 'Читает модуль вставки', tokens: 1200, toolUses: 1, durationMs: 2000 }],
          pauseMs: 200,
          finish: null
        },
        { kind: 'backgroundBash', command: 'npm run dev', chunks: ['готово\n'], pauseMs: 300, finish: null },
        { kind: 'text', text: 'Запустил в фоне.' }
      ]
    }
  })
  try {
    const input = win.locator('[data-testid="composer-input"]')
    await input.click()
    await input.fill('запусти обзор и сервер')
    await input.press('Enter')

    const counter = win.locator('[data-testid="status-bg"]')
    await expect(counter).toHaveText('Фоновые 2', { timeout: 15000 })
    await counter.click()
    const list = win.locator('[data-testid="bg-list"]')
    const agentRow = list.locator('[data-testid="bg-task"][data-kind="agent"]')
    const commandRow = list.locator('[data-testid="bg-task"][data-kind="command"]')
    await expect(agentRow).toHaveCount(1)
    await expect(commandRow).toHaveCount(1)
    await expect(agentRow).toContainText('Explore')
    await expect(agentRow).toContainText('Обзор модулей')
    await expect(agentRow).toContainText('Читает модуль вставки', { timeout: 10000 })
    await expect(commandRow).toContainText('npm run dev')

    await agentRow.locator('[data-testid="bg-open-agent"]').click()
    await expect(list).toHaveCount(0)
    const view = layer(win).locator('[data-testid="agent-view"]')
    await expect(view).toBeVisible()
    await expect(view).toContainText('Обзор модулей')
    await expect(view).toContainText('фон')
  } finally {
    await app.close()
  }
})

/**
 * The owner's look at the board: `QCLOD_SHOT=1 QCLOD_SHOT_DIR=<dir> npx playwright test agents -g снимки`.
 */
test.describe('снимки доски для владельца', () => {
  test.skip(process.env['QCLOD_SHOT'] !== '1', 'снимки делаются только по QCLOD_SHOT=1')

  const TASKS = [
    'Обзор модулей вставки',
    'Проверка типов во всём проекте',
    'Сборка renderer и main',
    'Поиск мест, где читается буфер обмена, и сводка по ним с примерами',
    'Прогон юнит-тестов',
    'Разбор логов последнего запуска',
    'Проверка доступности кнопок',
    'Сверка текстов интерфейса',
    'Поиск дублей обработчиков',
    'Проверка зависимостей',
    'Замер времени запуска',
    'Обзор стилей панели',
    'Сводка по истории изменений',
    'Проверка горячих клавиш',
    'Чтение настроек пользователя'
  ]
  /** n background agents: every third works, one fails, the rest are done. */
  const many = (n: number): object[] => [
    ...TASKS.slice(0, n).map((name, i) => ({
      kind: 'backgroundAgent',
      name,
      agentType: i % 2 === 0 ? 'Explore' : 'general-purpose',
      agentId: `a00000000000000${(i + 16).toString(16)}`,
      pauseMs: 80,
      progress: [{ summary: i % 3 === 0 ? `Читает src/модуль-${i}.ts` : undefined, tokens: 4000 + i * 900, toolUses: 2 + i, durationMs: 3000 + i * 500, lastTool: 'Read' }],
      finish:
        i % 3 === 0
          ? null
          : i === 4
            ? { status: 'failed', summary: 'Тесты не запустились: нет vitest.config', tokens: 3000, toolUses: 2, durationMs: 4000 }
            : { status: 'completed', summary: `Готово: ${name.toLowerCase()} — без замечаний.`, tokens: 9000 + i * 1300, toolUses: 4 + i, durationMs: 12000 + i * 2100 }
    })),
    { kind: 'text', text: 'Запустил агентов.' }
  ]

  for (const [n, size, name] of [
    [7, { width: 1180, height: 760 }, 'board-7'],
    [15, { width: 1180, height: 760 }, 'board-15'],
    [15, { width: 800, height: 760 }, 'board-15-narrow']
  ] as const) {
    test(`снимки: ${name}`, async () => {
      const { app, win } = await launchQclod({ script: { steps: many(n) }, size })
      try {
        await expect(win.locator('[data-testid="ribbon"]:visible')).toContainText('Запустил агентов.', { timeout: 20000 })
        await openAgents(win).click()
        await expect(nodes(win)).toHaveCount(n)
        await expect(group(win, 'problem')).toHaveCount(1, { timeout: 15000 })
        await expect(group(win, 'running').locator('[data-testid="agent-card"]')).toHaveCount(Math.ceil(n / 3))
        await win.waitForTimeout(400)
        await shot(win, name)
        await nodes(win).first().focus()
        await win.keyboard.press('ArrowDown')
        await shot(win, `${name}-focus`)
        await nodes(win).last().scrollIntoViewIfNeeded()
        await shot(win, `${name}-end`)
      } finally {
        await app.close()
      }
    })
  }
})
