// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { diffRows, MAX_DIFF_LINES } from '../../src/renderer/components/tool/DiffView'
import { outputText } from '../../src/renderer/components/tool/outputText'
import { LIST_PAGE, ToolBody } from '../../src/renderer/components/tool/ToolBody'
import { toolView, type ToolCardItem } from '../../src/shared/toolView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('outputText', () => {
  test('коды терминала уходят, текст остаётся', () => {
    expect(outputText('\x1b[32m✓\x1b[0m 12 passed')).toBe('✓ 12 passed')
  })

  test('строка, перерисованная на месте, остаётся последним состоянием', () => {
    expect(outputText('10%\r50%\r100%\nготово\r\nконец')).toBe('100%\nготово\nконец')
  })

  test('длинный вывод без \\r не меняется и не тормозит', () => {
    const big = 'x'.repeat(200_000)
    const started = performance.now()
    expect(outputText(big)).toBe(big)
    expect(performance.now() - started).toBeLessThan(200)
  })
})

describe('diffRows', () => {
  const hunk = (oldStart: number, lines: string[]): { oldStart: number; newStart: number; lines: string[] } => ({
    oldStart,
    newStart: oldStart,
    lines
  })

  test('номера старой и новой строки идут раздельно', () => {
    const { groups } = diffRows([hunk(10, [' a', '-b', '+c', ' d'])], '', true)
    expect(groups[0]!.map((r) => (r.kind === 'line' ? `${r.oldNo}|${r.newNo}` : r.kind))).toEqual(['10|10', '11|', '|11', '12|12'])
  })

  test('между несмежными кусками — сколько строк без изменений', () => {
    const { groups } = diffRows([hunk(1, [' a', '-b']), hunk(40, ['+c'])], '', true)
    expect(groups).toHaveLength(3)
    expect(groups[1]).toEqual([{ kind: 'gap', text: '37 строк без изменений' }])
    // Adjacent hunks need no separator.
    expect(diffRows([hunk(1, [' a']), hunk(2, ['+b'])], '', true).groups).toHaveLength(2)
  })

  test('без настоящих номеров строк куски разделяет «следующая правка»', () => {
    const { groups } = diffRows([hunk(1, ['-a']), hunk(1, ['+b'])], '', false)
    expect(groups[1]).toEqual([{ kind: 'gap', text: 'следующая правка' }])
  })

  test('подсветка по языку, но только в пределах бюджета строк', () => {
    const { groups } = diffRows([hunk(1, ['+const x = 1'])], 'ts', true)
    const row = groups[0]![0]!
    expect(row.kind === 'line' && row.tokens?.some((t) => t.kind === 'keyword')).toBe(true)

    const long = diffRows([hunk(1, Array.from({ length: MAX_DIFF_LINES + 25 }, (_, i) => `+l${i}`))], 'ts', true)
    expect(long.groups[0]).toHaveLength(MAX_DIFF_LINES)
    expect(long.hidden).toBe(25)
  })

  test('служебная строка диффа не занимает номер', () => {
    const { groups } = diffRows([hunk(1, ['-a', '\\ No newline at end of file', '+b'])], '', true)
    expect(groups[0]![1]).toEqual({ kind: 'note', text: 'No newline at end of file' })
  })
})

describe('ToolBody', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    )
    ;(window as unknown as { qclod: unknown }).qclod = { resolvePaths: vi.fn(async () => []) }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  function draw(item: ToolCardItem): void {
    act(() => root.render(createElement(ToolBody, { item, view: toolView(item), cwd: 'C:\\p', tabId: 't1' })))
  }
  const q = (testId: string): HTMLElement | null => host.querySelector(`[data-testid="${testId}"]`)

  const done = (name: string, input: Record<string, unknown>, output: unknown, detail = ''): ToolCardItem => ({
    kind: 'tool',
    id: 'i1',
    toolUseId: 't1',
    name,
    target: '',
    summary: '',
    detail,
    state: 'done',
    input,
    ...(output === undefined ? {} : { output })
  })

  test('вывод команды показан без кодов терминала', () => {
    draw(done('Bash', { command: 'npm test' }, { stdout: '\x1b[32mok\x1b[0m', stderr: '\x1b[31mwarn\x1b[0m', interrupted: false }))
    expect(q('tool-stdout')!.textContent).toBe('ok')
    expect(q('tool-stderr')!.textContent).toBe('warn')
    expect(host.querySelectorAll('[data-testid="tool-copy"]')).toHaveLength(2)
  })

  test('ошибка без текста не пустая', () => {
    draw({ kind: 'toolError', id: 'e', toolUseId: 't', name: 'Bash', target: '', error: '  ', input: { command: 'x' } })
    expect(q('tool-error')!.textContent).toBe('Инструмент не сообщил причину.')
  })

  test('MultiEdit: дифф с разделителем между кусками', () => {
    draw(
      done(
        'MultiEdit',
        { file_path: 'a.ts', edits: [] },
        { filePath: 'a.ts', structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }, { oldStart: 30, newStart: 30, lines: ['+c'] }] }
      )
    )
    expect(q('tool-diff')!.querySelectorAll('.diff-line')).toHaveLength(3)
    expect(q('diff-gap')!.textContent).toBe('28 строк без изменений')
  })

  test('длинный список файлов показан началом, остальное — по кнопке', () => {
    const filenames = Array.from({ length: LIST_PAGE + 30 }, (_, i) => `src/f${i}.ts`)
    draw(done('Glob', { pattern: '**/*.ts' }, { numFiles: filenames.length, filenames, truncated: false }))
    expect(host.querySelectorAll('[data-testid="tool-match"]')).toHaveLength(LIST_PAGE)
    expect(q('tool-list-more')!.textContent).toBe(`Показать все ${LIST_PAGE + 30}`)
    act(() => q('tool-list-more')!.click())
    expect(host.querySelectorAll('[data-testid="tool-match"]')).toHaveLength(LIST_PAGE + 30)
  })

  test('прочитанная картинка — не «пусто»', () => {
    draw(done('Read', { file_path: 'shot.png' }, { type: 'image', file: { base64: '', type: 'image/png', originalSize: 2048, dimensions: { originalWidth: 80, originalHeight: 60 } } }))
    expect(q('tool-media')!.textContent).toBe('картинка · 2 КБ · 80×60')
    expect(host.textContent).not.toContain('пусто')
  })

  test('план ExitPlanMode — текстом, без таблицы аргументов', () => {
    draw(done('ExitPlanMode', { plan: '1. раз\n2. два' }, undefined, 'ok'))
    expect(q('tool-args')).toBeNull()
    expect(host.querySelector('.tool-pre')!.textContent).toBe('1. раз\n2. два')
  })
})
