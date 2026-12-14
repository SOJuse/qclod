// 1.1.0: the `Artifact` tool's card — what was published and its address (opens in «Просмотр»).
import { describe, expect, test } from 'vitest'
import { artifactView } from '@shared/artifactView'
import { cardOutcome, toolOutcome, toolView, type ToolCardItem } from '@shared/toolView'

function tool(input: Record<string, unknown>, output: unknown, name = 'Artifact'): ToolCardItem {
  return {
    kind: 'tool',
    id: 'i1',
    toolUseId: 't1',
    name,
    target: '',
    summary: '',
    detail: 'Published https://claude.ai/public/artifacts/abc',
    state: 'done',
    input,
    ...(output === undefined ? {} : { output })
  }
}

const URL = 'https://claude.ai/public/artifacts/abc'

describe('карточка Artifact', () => {
  test('публикация: название, версия, ссылка и файл', () => {
    const item = tool({ file_path: 'C:/work/report.html' }, { url: URL, path: 'C:/work/report.html', title: 'Отчёт', version: '3' })
    const v = toolView(item)
    expect(v).toMatchObject({ type: 'artifact', action: 'publish', title: 'Отчёт', version: '3', url: URL, path: 'C:/work/report.html', items: [] })
    expect(toolOutcome(item, v)).toBe('опубликован')
  })

  test('обновление и «без изменений» видны на свёрнутой карточке', () => {
    const updated = tool({ file_path: 'a.html' }, { url: URL, path: 'a.html', updated: true })
    expect(cardOutcome(updated, toolView(updated))).toBe('обновлён')
    const same = tool({ file_path: 'a.html' }, { url: URL, path: 'a.html', unchanged: true })
    expect(cardOutcome(same, toolView(same))).toBe('без изменений')
  })

  test('без названия и версии — только то, что есть; файл берётся из запроса', () => {
    const v = toolView(tool({ file_path: 'a.html', title: 'Из запроса' }, { url: URL }))
    expect(v).toMatchObject({ type: 'artifact', title: 'Из запроса', version: '', path: 'a.html', warnings: [] })
  })

  test('список: каждая запись — ссылка, запись без веб-адреса пропускается', () => {
    const item = tool(
      { action: 'list' },
      {
        artifacts: [
          { title: 'Первый', url: 'https://claude.ai/a/1', rel: 'mine', pinned: true, updatedAt: '2026-12-01T10:00:00Z' },
          { title: '', url: 'https://claude.ai/a/2', rel: 'shared' },
          { title: 'Плохой', url: 'javascript:alert(1)' },
          'мусор'
        ],
        total: 40
      }
    )
    const v = toolView(item)
    expect(v).toMatchObject({
      type: 'artifact',
      action: 'list',
      url: '',
      total: 40,
      items: [
        { title: 'Первый', url: 'https://claude.ai/a/1', note: 'мой · закреплён · 2026-12-01' },
        { title: 'https://claude.ai/a/2', url: 'https://claude.ai/a/2', note: 'общий' }
      ]
    })
    expect(toolOutcome(item, v)).toBe('2 артефакта')
    const empty = tool({ action: 'list' }, { artifacts: [] })
    expect(toolView(empty)).toMatchObject({ type: 'artifact', items: [] })
    expect(toolOutcome(empty, toolView(empty))).toBe('0 артефактов')
  })

  test('чтение: адрес и взятый текст; слежение: адрес из вложенного объекта', () => {
    const read = tool({ action: 'read', url: URL }, { read: { url: URL, result: 'текст страницы', title: 'Отчёт', code: 200, bytes: 10 } })
    expect(toolView(read)).toMatchObject({ type: 'artifact', action: 'read', url: URL, title: 'Отчёт', text: 'текст страницы' })
    expect(toolOutcome(read, toolView(read))).toBe('готово')
    expect(toolView(tool({ action: 'unwatch' }, { unwatch: { url: URL, was_watching: true } }))).toMatchObject({ type: 'artifact', url: URL })
    // No output yet (the call is running): the address the call named.
    expect(toolView(tool({ action: 'pin', url: URL }, undefined))).toMatchObject({ type: 'artifact', action: 'pin', url: URL })
  })

  test('ссылкой становится только http(s)', () => {
    for (const bad of ['javascript:alert(1)', 'file:///C:/x.html', 'ms-msdt:/id', '', 42]) {
      expect(artifactView({}, { url: bad, path: 'a.html' })).toBeNull()
      expect(toolView(tool({}, { url: bad })).type).toBe('generic')
    }
  })

  test('без адреса, с ошибкой или чужой формой — обычная карточка, не падение', () => {
    expect(toolView(tool({ action: 'list_types' }, { types: ['html'] })).type).toBe('generic')
    expect(toolView(tool({}, 'строка')).type).toBe('generic')
    expect(toolView(tool({}, null)).type).toBe('generic')
    const failed: ToolCardItem = { kind: 'toolError', id: 'i2', toolUseId: 't2', name: 'Artifact', target: '', error: 'Не опубликовано', input: { file_path: 'a.html', url: URL } }
    expect(toolView(failed)).toEqual({ type: 'generic', text: 'Не опубликовано' })
    // Another tool with a `url` in its output is not an artifact.
    expect(toolView(tool({}, { url: URL }, 'SomethingElse')).type).toBe('generic')
  })

  test('предупреждения — только строки; версия числом читается', () => {
    const v = artifactView({}, { url: URL, version: 2, warnings: ['Большой файл', 5, null] })
    expect(v).toMatchObject({ version: '2', warnings: ['Большой файл'] })
  })
})
