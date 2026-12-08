import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import {
  attachmentsOf,
  fileKind,
  imagePathsInText,
  inlineImagesOf,
  sendUserFileInput,
  INLINE_IMAGE_MAX
} from '../../src/shared/attachments'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { groupRows } from '../../src/renderer/chat/groupRows'
import { viewerAccess, type ViewerDeps } from '../../src/main/files/viewerIpc'
import type { RibbonItem } from '../../src/shared/types'
import { cleanTemps, tempDir } from './relayHarness'

afterEach(cleanTemps)

const tool = (id: string, name: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}): RibbonItem =>
  ({ id, kind: 'tool', toolUseId: `tu-${id}`, name, target: '', summary: '', detail: '', state: 'done', input, ...extra }) as RibbonItem

describe('SendUserFile и картинки в результатах', () => {
  test('входные поля читаются во всех написаниях', () => {
    expect(sendUserFileInput({ path: 'a.png', caption: 'вот' })).toEqual({
      files: [{ path: 'a.png', name: 'a.png' }],
      caption: 'вот'
    })
    expect(sendUserFileInput({ files: ['C:\\x\\b.md', { path: '/x/c.png' }, 'C:\\x\\b.md'], message: 'два файла' })).toEqual({
      files: [
        { path: 'C:\\x\\b.md', name: 'b.md' },
        { path: '/x/c.png', name: 'c.png' }
      ],
      caption: 'два файла'
    })
    expect(sendUserFileInput(undefined)).toEqual({ files: [], caption: '' })
    expect(sendUserFileInput({ path: 5 })).toEqual({ files: [], caption: '' })
  })

  test('вид файла по расширению', () => {
    expect(fileKind('a.PNG')).toBe('image')
    expect(fileKind('a.md')).toBe('markdown')
    expect(fileKind('a.pdf')).toBe('pdf')
    expect(fileKind('a.ts')).toBe('code')
    expect(fileKind('a.log')).toBe('text')
    expect(fileKind('a.zip')).toBe('archive')
    expect(fileKind('Makefile')).toBe('other')
  })

  test('attachmentsOf: SendUserFile, Read картинки, вызов с image-блоками; обычный вызов — нет', () => {
    expect(attachmentsOf(tool('a', 'SendUserFile', { paths: ['1.png', '2.png', 'n.md'] }))?.files).toHaveLength(3)
    expect(attachmentsOf(tool('b', 'Read', { file_path: 'C:\\p\\shot.png' }))?.files[0]?.name).toBe('shot.png')
    expect(attachmentsOf(tool('c', 'Read', { file_path: 'a.ts' }))).toBeNull()
    const shot = { mediaType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }
    expect(attachmentsOf(tool('d', 'mcp__browser__screenshot', {}, { images: [shot] }))?.images).toEqual([shot])
    expect(attachmentsOf(tool('e', 'Bash', { command: 'ls' }))).toBeNull()
    expect(attachmentsOf(tool('f', 'SendUserFile', {}))).toBeNull()
  })

  test('image-блоки: только base64 png/jpeg/gif/webp, тяжёлые отбрасываются', () => {
    const ok = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }
    const svg = { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'PHN2' } }
    const heavy = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(INLINE_IMAGE_MAX + 1) } }
    const url = { type: 'image', source: { type: 'url', url: 'https://x/y.png' } }
    expect(inlineImagesOf([ok, svg, heavy, url, { type: 'text', text: 'x' }])).toEqual([
      { mediaType: 'image/png', dataUrl: 'data:image/png;base64,iVBOR' }
    ])
    expect(inlineImagesOf('строка')).toEqual([])
  })

  test('RibbonBuilder: картинка из tool_result попадает в карточку', () => {
    const b = new RibbonBuilder()
    b.apply({
      type: 'assistant',
      uuid: 'a1',
      session_id: 's',
      parent_tool_use_id: null,
      message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__b__screenshot', input: {} }] }
    })
    b.apply({
      type: 'user',
      uuid: 'u1',
      session_id: 's',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu1',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }]
          }
        ]
      }
    })
    const card = b.items.find((i) => i.kind === 'tool')
    expect(card && attachmentsOf(card)?.images).toHaveLength(1)
  })

  test('не складывается в группу «Инструменты»', () => {
    const rows = [
      tool('1', 'Read', { file_path: 'a.ts' }),
      tool('2', 'Read', { file_path: 'shot.png' }),
      tool('3', 'Read', { file_path: 'b.ts' }),
      tool('4', 'Read', { file_path: 'c.ts' })
    ]
    expect(groupRows(rows, () => false).map((r) => r.kind)).toEqual(['item', 'item', 'toolGroup'])
    const send = groupRows([tool('s', 'SendUserFile', { path: 'x.md' }), tool('t', 'SendUserFile', { path: 'y.md' })], () => false)
    expect(send.map((r) => r.kind)).toEqual(['item', 'item'])
  })

  test('пути к картинкам в тексте ответа', () => {
    expect(imagePathsInText('Снимок: `C:\\p\\shots\\a.png` и ./out/b.JPG, см. https://x.io/c.png.')).toEqual([
      'C:\\p\\shots\\a.png',
      './out/b.JPG'
    ])
    expect(imagePathsInText('ничего')).toEqual([])
  })
})

describe('filesPreview: проверка путей в main', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

  function setup(server = false) {
    const cwd = tempDir('qclod-prev-')
    const other = tempDir('qclod-prev-other-')
    writeFileSync(join(cwd, 'a.png'), PNG)
    writeFileSync(join(cwd, 'n.md'), '# x')
    writeFileSync(join(cwd, 'fake.png'), 'not a picture')
    writeFileSync(join(other, 'o.png'), PNG)
    const made: number[] = []
    const known = new Set<string>()
    const deps: ViewerDeps = {
      tab: (id) => (id === 't1' ? { cwd, ...(server ? { server: { hostId: 'h' } } : {}) } : undefined),
      knowsLocal: (p) => known.has(p),
      client: async () => {
        throw new Error('нет')
      },
      userData: cwd,
      openPath: async () => 'opened',
      makeThumb: (_bytes, side) => {
        made.push(side)
        return { dataUrl: 'data:image/jpeg;base64,AA==', width: 10, height: 10 }
      }
    }
    return { cwd, other, made, known, viewer: viewerAccess(deps) }
  }

  test('картинка в папке чата: размер и миниатюра ≤ 512', async () => {
    const { cwd, made, viewer } = setup()
    expect(await viewer.preview('t1', join(cwd, 'a.png'))).toMatchObject({ kind: 'ok', size: 12, thumb: { width: 10 } })
    expect(made).toEqual([512])
  })

  test('не картинка по сигнатуре и .md — только размер', async () => {
    const { cwd, made, viewer } = setup()
    expect(await viewer.preview('t1', join(cwd, 'n.md'))).toEqual({ kind: 'ok', size: 3 })
    expect(await viewer.preview('t1', join(cwd, 'fake.png'))).toEqual({ kind: 'ok', size: 13 })
    expect(made).toEqual([])
  })

  test('вне папки чата — отказ, пока чат не назвал файл', async () => {
    const { other, known, viewer } = setup()
    const path = join(other, 'o.png')
    expect(await viewer.preview('t1', path)).toEqual({ kind: 'error', message: 'этот файл не из этого чата' })
    known.add(path)
    expect((await viewer.preview('t1', path)).kind).toBe('ok')
  })

  test('чужой чат, относительный путь, папка, серверный чат, мусор — отказ', async () => {
    const { cwd, viewer } = setup()
    expect((await viewer.preview('нет', join(cwd, 'a.png'))).kind).toBe('error')
    expect((await viewer.preview('t1', 'a.png')).kind).toBe('error')
    expect((await viewer.preview('t1', cwd)).kind).toBe('error')
    expect(await viewer.preview('t1', join(cwd, 'нет.png'))).toEqual({ kind: 'error', message: 'файла нет' })
    expect((await viewer.preview(5, 5)).kind).toBe('error')
    expect((await setup(true).viewer.preview('t1', '/x/a.png')).kind).toBe('error')
  })
})
