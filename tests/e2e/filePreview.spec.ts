import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { shot } from './helpers/shot'

/** 1.1: files the agent sends show up as a gallery and file cards, with a full-screen view. */

let project: string
let profile: string
let app: ElectronApplication | null = null

/** A gradient PNG, made here: something that looks like a picture, not a flat square. */
function png(width: number, height: number, from: [number, number, number], to: [number, number, number]): Buffer {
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
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x++) {
      const t = (x / width + y / height) / 2
      for (let c = 0; c < 3; c++) row[1 + x * 3 + c] = Math.round(from[c]! + (to[c]! - from[c]!) * t)
    }
    rows.push(row)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

test.beforeEach(() => {
  project = realpathSync.native(mkdtempSync(join(tmpdir(), 'qclod-fp-')))
  writeFileSync(join(project, 'график.png'), png(1200, 800, [40, 90, 200], [230, 170, 60]))
  writeFileSync(join(project, 'схема.png'), png(900, 900, [30, 160, 120], [20, 40, 90]))
  writeFileSync(join(project, 'отчёт.md'), '# Отчёт\n\nИтоги недели.\n', 'utf8')
  profile = mkdtempSync(join(tmpdir(), 'qclod-fp-profile-'))
  writeFileSync(join(profile, 'tabs.json'), JSON.stringify([{ id: 'a', cwd: project, title: 'Файлы', overrides: {} }]), 'utf8')
})

test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  app = null
  rmSync(profile, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

async function launch(): Promise<Page> {
  app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      QCLOD_USER_DATA: profile,
      QCLOD_FAKE_SHELL: '1',
      QCLOD_FAKE_SDK_SCRIPT: JSON.stringify({
        steps: [
          { kind: 'text', text: 'Собрал результаты.' },
          {
            kind: 'tool',
            name: 'SendUserFile',
            input: { paths: ['график.png', 'схема.png', 'отчёт.md'], caption: 'Результаты за неделю' },
            result: 'Отправлено файлов: 3'
          }
        ]
      })
    } as Record<string, string>
  })
  return app.firstWindow()
}

test('SendUserFile: галерея из двух миниатюр и карточка файла; просмотр на весь экран, ←/→, Esc', async () => {
  const win = await launch()
  const thumbs = win.locator('[data-testid="attach-thumb"] img')
  await expect(thumbs).toHaveCount(2, { timeout: 15000 })
  // Not a folded tool card: the files are in plain view.
  await expect(win.locator('[data-testid="tool-card"]')).toHaveCount(0)
  const file = win.locator('[data-testid="attach-file"]')
  await expect(file).toContainText('отчёт.md')
  await expect(file.locator('[data-testid="attach-view"]')).toBeVisible()
  // The thumbnail is made by main: a real picture, no more than 512 px.
  // The <img> is in the DOM before its bytes are decoded: the size is read once it has one.
  const sideOf = (): Promise<number> =>
    thumbs.first().evaluate((img: HTMLImageElement) => Math.max(img.naturalWidth, img.naturalHeight))
  await expect.poll(sideOf, { message: 'миниатюра загрузилась', timeout: 10000 }).toBeGreaterThan(0)
  expect(await sideOf()).toBeLessThanOrEqual(512)
  await shot(win, 'ribbon-gallery')

  await win.locator('[data-testid="attach-thumb"]').first().click()
  const box = win.locator('[data-testid="lightbox"]')
  await expect(box).toBeVisible()
  await expect(win.locator('[data-testid="lightbox-name"]')).toHaveText('график.png')
  await expect(win.locator('[data-testid="lightbox-count"]')).toHaveText('1 из 2')
  // The whole picture replaces the thumbnail once main has read it.
  await expect
    .poll(() => win.locator('[data-testid="lightbox-image"]').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1200)
  await shot(win, 'ribbon-lightbox')
  await win.keyboard.press('ArrowRight')
  await expect(win.locator('[data-testid="lightbox-name"]')).toHaveText('схема.png')
  await win.keyboard.press('Escape')
  await expect(box).toHaveCount(0)

  // A markdown file opens in the pane's viewer.
  await file.locator('[data-testid="attach-view"]').click()
  await expect(win.locator('[data-testid="viewer-markdown"] h2')).toHaveText('Отчёт', { timeout: 10000 })
})
