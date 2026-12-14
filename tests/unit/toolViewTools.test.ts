import { describe, expect, test } from 'vitest'
import { toolOutcome, toolView, type ToolCardItem } from '../../src/shared/toolView'

type ToolItem = Extract<ToolCardItem, { kind: 'tool' }>

function tool(name: string, input: Record<string, unknown>, output: unknown, extra: Partial<ToolItem> = {}): ToolCardItem {
  return {
    kind: 'tool',
    id: 'i1',
    toolUseId: 't1',
    name,
    target: '',
    summary: '',
    detail: '',
    state: 'done',
    input,
    ...(output === undefined ? {} : { output }),
    ...extra
  }
}

function failed(name: string, input: Record<string, unknown>, error: string): ToolCardItem {
  return { kind: 'toolError', id: 'i2', toolUseId: 't2', name, target: '', error, input }
}

describe('toolView: инструменты, которые раньше падали в таблицу аргументов', () => {
  test('PowerShell — команда, как Bash', () => {
    const item = tool('PowerShell', { command: 'Get-ChildItem', description: 'список' }, { stdout: 'a.ts', stderr: '', interrupted: false })
    expect(toolView(item)).toMatchObject({ type: 'command', command: 'Get-ChildItem', description: 'список', stdout: 'a.ts' })
  })

  test('MultiEdit: все правки одним диффом из structuredPatch', () => {
    const item = tool(
      'MultiEdit',
      { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] },
      {
        filePath: 'a.ts',
        structuredPatch: [
          { oldStart: 1, newStart: 1, lines: ['-a', '+b'] },
          { oldStart: 40, newStart: 40, lines: ['-c', '+d'] }
        ]
      }
    )
    const v = toolView(item)
    expect(v).toMatchObject({ type: 'edit', path: 'a.ts', added: 2, removed: 2, exact: true })
    expect(v.type === 'edit' && v.hunks).toHaveLength(2)
    expect(toolOutcome(item, v)).toBe('+2 −2')
  })

  test('MultiEdit без output: по куску на правку, номера строк не настоящие', () => {
    const v = toolView(
      tool('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b\nb2' }, { old_string: 'c', new_string: '' }] }, undefined)
    )
    expect(v).toMatchObject({ type: 'edit', path: 'a.ts', added: 2, removed: 2, exact: false })
    expect(v.type === 'edit' && v.hunks.map((h) => h.lines)).toEqual([['-a', '+b', '+b2'], ['-c']])
  })

  test('Edit без output — номера строк тоже не настоящие', () => {
    expect(toolView(tool('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, undefined))).toMatchObject({ exact: false })
  })

  test('MultiEdit: кривой вход и неудача не падают и не показывают правку, которой не было', () => {
    expect(toolView(tool('MultiEdit', { file_path: 'a.ts', edits: 'нет' }, undefined))).toMatchObject({ type: 'edit', hunks: [] })
    expect(
      toolView(failed('MultiEdit', { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: 'b' }] }, 'String to replace not found'))
    ).toEqual({ type: 'generic', text: 'String to replace not found' })
  })

  test('NotebookEdit: замена ячейки — было и стало', () => {
    const item = tool(
      'NotebookEdit',
      { notebook_path: 'n.ipynb', cell_id: 'c1', new_source: 'print(2)' },
      {
        notebook_path: 'n.ipynb',
        cell_id: 'c1',
        cell_type: 'code',
        language: 'python',
        edit_mode: 'replace',
        old_source: 'print(1)',
        new_source: 'print(2)'
      }
    )
    const v = toolView(item)
    expect(v).toMatchObject({
      type: 'edit',
      path: 'n.ipynb',
      added: 1,
      removed: 1,
      exact: false,
      language: 'python',
      note: 'ячейка c1 · замена'
    })
    expect(v.type === 'edit' && v.hunks[0]!.lines).toEqual(['-print(1)', '+print(2)'])
  })

  test('NotebookEdit: вставка и удаление', () => {
    const inserted = toolView(
      tool('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'a\nb', edit_mode: 'insert', cell_type: 'markdown' }, undefined)
    )
    expect(inserted).toMatchObject({ type: 'edit', added: 2, removed: 0, note: 'новая ячейка' })
    const deleted = toolView(
      tool(
        'NotebookEdit',
        { notebook_path: 'n.ipynb', cell_id: 'c2', new_source: '', edit_mode: 'delete' },
        { edit_mode: 'delete', old_source: 'x', new_source: '' }
      )
    )
    expect(deleted).toMatchObject({ type: 'edit', added: 0, removed: 1, note: 'ячейка c2 · удаление' })
    expect(toolView(failed('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'a' }, 'Cell not found')).type).toBe('generic')
  })

  test('LS: дерево из текста — список путей', () => {
    const item = tool('LS', { path: 'C:\\p' }, undefined, {
      detail: '- C:\\p\\\n  - src\\\n    - a.ts\n    - b.ts\n  - README.md\n'
    })
    const v = toolView(item)
    expect(v).toMatchObject({
      type: 'search',
      pattern: '',
      where: 'C:\\p',
      unit: 'entries',
      count: 4,
      files: ['C:\\p\\src\\', 'C:\\p\\src\\a.ts', 'C:\\p\\src\\b.ts', 'C:\\p\\README.md']
    })
    expect(toolOutcome(item, v)).toBe('4 элемента')
    // Text that is no tree stays the tool's own words.
    expect(toolView(tool('LS', { path: 'C:\\p' }, undefined, { detail: 'пусто' }))).toEqual({ type: 'generic', text: 'пусто' })
  })

  test('Read картинки, PDF и блокнота — не «пусто»', () => {
    const image = tool(
      'Read',
      { file_path: 'shot.png' },
      { type: 'image', file: { base64: 'AAAA', type: 'image/png', originalSize: 20480, dimensions: { originalWidth: 800, originalHeight: 600 } } }
    )
    const v = toolView(image)
    expect(v).toMatchObject({ type: 'read', path: 'shot.png', preview: [], media: { kind: 'image', size: 20480, width: 800, height: 600 } })
    expect(toolOutcome(image, v)).toBe('картинка · 20 КБ')
    const pdf = tool('Read', { file_path: 'a.pdf' }, { type: 'pdf', file: { filePath: 'a.pdf', base64: '', originalSize: 2_097_152 } })
    expect(toolOutcome(pdf, toolView(pdf))).toBe('PDF · 2,0 МБ')
    const nb = tool('Read', { file_path: 'n.ipynb' }, { type: 'notebook', file: { filePath: 'n.ipynb', cells: [{}, {}, {}] } })
    expect(toolOutcome(nb, toolView(nb))).toBe('3 ячейки')
    const parts = tool('Read', { file_path: 'big.pdf' }, { type: 'parts', file: { filePath: 'big.pdf', originalSize: 1, count: 5, outputDir: 'x' } })
    expect(toolOutcome(parts, toolView(parts))).toBe('5 страниц')
  })

  test('Glob и Grep: обрезанный список помечен', () => {
    expect(toolView(tool('Glob', { pattern: '**/*' }, { numFiles: 100, filenames: ['a'], truncated: true }))).toMatchObject({ truncated: true })
    expect(toolView(tool('Grep', { pattern: 'x' }, { mode: 'files_with_matches', numFiles: 1, filenames: ['a'] }))).not.toHaveProperty('truncated')
    const count = tool(
      'Grep',
      { pattern: 'x', output_mode: 'count' },
      { mode: 'count', numFiles: 2, filenames: [], content: 'a.ts:3\nb.ts:1', numMatches: 4 }
    )
    expect(toolOutcome(count, toolView(count))).toBe('4 совпадения')
  })

  test('ToolSearch: найденные инструменты', () => {
    const item = tool('ToolSearch', { query: 'select:WebFetch' }, { matches: ['WebFetch', 'WebSearch'], query: 'select:WebFetch', total_deferred_tools: 80 })
    const v = toolView(item)
    expect(v).toMatchObject({ type: 'search', pattern: 'select:WebFetch', files: [], content: 'WebFetch\nWebSearch', count: 2, unit: 'tools' })
    expect(toolOutcome(item, v)).toBe('2 инструмента')
  })

  test('ExitPlanMode: план текстом, а не ячейкой таблицы', () => {
    expect(toolView(tool('ExitPlanMode', { plan: '# План\n1. раз' }, undefined, { detail: 'User has approved your plan.' }))).toEqual({
      type: 'generic',
      text: '# План\n1. раз',
      label: 'План',
      hideArgs: true
    })
  })

  test('Monitor: команда, ушедшая в фон', () => {
    const item = tool('Monitor', { description: 'логи', timeout_ms: 60000, command: 'tail -f a.log' }, { taskId: 'm1', timeoutMs: 60000 })
    const v = toolView(item)
    expect(v).toMatchObject({ type: 'command', command: 'tail -f a.log', description: 'логи', backgroundTaskId: 'm1' })
    expect(toolOutcome(item, v)).toBe('в фоне')
  })

  test('WebSearch: выдержка рядом с заголовком', () => {
    const v = toolView(
      tool('WebSearch', { query: 'q' }, { query: 'q', results: [{ tool_use_id: 't', content: [{ title: 'T', url: 'https://x', snippet: 'кусок' }] }] })
    )
    expect(v).toMatchObject({ results: [{ title: 'T', url: 'https://x', snippet: 'кусок' }] })
  })
})
