import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { shot } from './helpers/shot'

/** 1.0.3: a .md named by the agent opens rendered in the pane's viewer; «Просмотр / Текст»; its links. */

let project: string
let profile: string
let app: ElectronApplication | null = null

/** A small solid PNG, made here: the picture the document shows by its relative path. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => rgb[i % 3]!)])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const GUIDE = [
  '# Руководство',
  '',
  'Документ рядом с кодом: **жирный**, *курсив*, `код` и [соседний файл](other.md).',
  '',
  '## Шаги',
  '',
  '1. Установить зависимости',
  '2. Собрать',
  '   - вложенный пункт',
  '',
  '| Команда | Что делает |',
  '|---|---|',
  '| `npm run build` | сборка |',
  '| `npm test` | тесты |',
  '',
  '```ts',
  'export function hello(name: string): string {',
  '  return `привет, ${name}`',
  '}',
  '```',
  '',
  '![схема](img/схема.png)',
  '',
  'Сайт: [example.com](https://example.com).'
].join('\n')

test.beforeEach(() => {
  project = realpathSync.native(mkdtempSync(join(tmpdir(), 'qclod-md-')))
  mkdirSync(join(project, 'docs', 'img'), { recursive: true })
  writeFileSync(join(project, 'docs', 'guide.md'), GUIDE, 'utf8')
  writeFileSync(join(project, 'docs', 'other.md'), '# Другой файл\n\nОткрыт по ссылке из руководства.\n', 'utf8')
  writeFileSync(join(project, 'docs', 'img', 'схема.png'), png(240, 60, [90, 130, 240]))
  profile = mkdtempSync(join(tmpdir(), 'qclod-md-profile-'))
  writeFileSync(join(profile, 'tabs.json'), JSON.stringify([{ id: 'a', cwd: project, title: 'Документы', overrides: {} }]), 'utf8')
})

test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  app = null
  rmSync(profile, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

async function launch(text: string): Promise<Page> {
  app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_FAKE_SHELL: '1',
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({ steps: [{ kind: 'text', text }] })
    } as Record<string, string>
  })
  return app.firstWindow()
}

test('путь к .md в ленте открывает просмотр: заголовки, список, таблица, код, картинка; ссылки; «Просмотр / Текст»', async () => {
  const win = await launch('Написал руководство: `docs/guide.md`.')
  const link = win.locator('[data-testid="path-link"]').first()
  await expect(link).toHaveText('docs/guide.md', { timeout: 15000 })
  await link.click()

  const md = win.locator('[data-testid="viewer-markdown"]')
  await expect(md.locator('h2')).toHaveText('Руководство', { timeout: 10000 })
  await expect(md.locator('ol li').first()).toContainText('Установить зависимости')
  await expect(md.locator('table td')).toHaveCount(4)
  await expect(md.locator('[data-testid="md-code"] .tok-keyword').first()).toHaveText('export')
  await expect(md.locator('[data-testid="md-image"]')).toBeVisible({ timeout: 10000 })
  // Not opened in another program: the shell was never asked.
  expect(await app!.evaluate(() => (globalThis as { __qclodShellLog?: unknown[] }).__qclodShellLog ?? [])).toEqual([])
  await shot(win, 'markdown-viewer')

  // «Текст»: the file as it is, with its line numbers.
  await win.locator('[data-testid="viewer-md-text"]').click()
  await expect(win.locator('[data-testid="viewer-text"]')).toContainText('# Руководство')
  await win.locator('[data-testid="viewer-md-preview"]').click()

  // A link to another file opens it here.
  await md.locator('[data-testid="md-file-link"]').click()
  await expect(win.locator('[data-testid="viewer-markdown"] h2')).toHaveText('Другой файл', { timeout: 10000 })
})
