// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FileViewer, loadMarkdownMode } from '../../src/renderer/components/viewer/FileViewer'
import { LinkedText } from '../../src/renderer/paths/PathLink'
import { docPath, isMarkdownPath, linkTarget } from '../../src/renderer/markdown/docLinks'
import { parseInline } from '../../src/renderer/markdown/parse'
import { useAppStore } from '../../src/renderer/state/useAppStore'
import type { ResolvedPath, TabState, ViewerContent } from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('адреса ссылок в документе', () => {
  test('куда ведёт ссылка: http — в браузер, файл — с #L, якорь и чужая схема — никуда', () => {
    expect(linkTarget('https://example.com/a')).toEqual({ kind: 'web', url: 'https://example.com/a' })
    expect(linkTarget('docs/план.md')).toEqual({ kind: 'file', path: 'docs/план.md' })
    expect(linkTarget('мои%20заметки/a.md#раздел')).toEqual({ kind: 'file', path: 'мои заметки/a.md' })
    expect(linkTarget('src/a.ts#L12')).toEqual({ kind: 'file', path: 'src/a.ts#L12' })
    expect(linkTarget('#раздел')).toEqual({ kind: 'none' })
    expect(linkTarget('javascript:alert(1)')).toEqual({ kind: 'none' })
    expect(linkTarget('file:///C:/a.md')).toEqual({ kind: 'none' })
  })

  test('путь от места документа: ./, ../, абсолютный, сервер', () => {
    expect(docPath('C:\\p\\docs\\guide.md', 'other.md')).toBe('C:\\p\\docs\\other.md')
    expect(docPath('C:\\p\\docs\\guide.md', './img/a.png')).toBe('C:\\p\\docs\\img\\a.png')
    expect(docPath('C:\\p\\docs\\guide.md', '../README.md#L3')).toBe('C:\\p\\README.md#L3')
    expect(docPath('C:\\p\\docs\\guide.md', 'C:/x/y.md')).toBe('C:/x/y.md')
    expect(docPath('/srv/app/docs/a.md', '../b.md')).toBe('/srv/app/b.md')
    expect(isMarkdownPath('C:\\p\\README.MD')).toBe(true)
    expect(isMarkdownPath('C:\\p\\a.markdown')).toBe(true)
    expect(isMarkdownPath('C:\\p\\a.ts')).toBe(false)
  })

  test('картинка и ссылка с пробелами в <…>', () => {
    expect(parseInline('![схема](img/схема 1.png)')).not.toEqual([{ kind: 'image', src: 'img/схема 1.png', alt: 'схема' }])
    expect(parseInline('![схема](<img/схема 1.png>)')).toEqual([{ kind: 'image', src: 'img/схема 1.png', alt: 'схема' }])
    expect(parseInline('[план](<мои заметки/план.md>)')).toEqual([
      { kind: 'link', href: 'мои заметки/план.md', spans: [{ kind: 'text', text: 'план' }] }
    ])
  })
})

const DOC = [
  '# Руководство',
  '',
  '- пункт',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```ts',
  'const x = 1',
  '```',
  '',
  'См. [другой](other.md), [сайт](https://example.com) и ![схема](img/a.png).'
].join('\n')

const tab: TabState = { id: 't1', cwd: 'C:\\p', title: 'p', overrides: {}, status: 'idle', badge: false }

let root: Root | null = null
let host: HTMLDivElement
const external: string[] = []
const reads: string[] = []

/** Main as the viewer sees it: the document, its picture, and which addresses exist. */
function stubMain(): void {
  Object.assign(window, {
    qclod: {
      readForViewer: async (_s: unknown, _t: string, path: string): Promise<ViewerContent> => {
        reads.push(path)
        if (path.endsWith('.png')) return { kind: 'image', dataUrl: 'data:image/png;base64,AAAA', size: 3 }
        return { kind: 'text', text: DOC, language: 'markdown', size: DOC.length, truncated: false }
      },
      resolvePaths: async (_t: string, raws: string[]): Promise<Array<ResolvedPath | null>> =>
        raws.map((raw) =>
          raw === 'C:\\p\\docs\\other.md' || raw === 'C:\\p\\docs\\img\\a.png'
            ? { raw, absPath: raw, isDir: false }
            : null
        ),
      openExternal: async (url: string) => void external.push(url),
      openPath: async () => 'opened'
    }
  })
}

beforeEach(() => {
  window.localStorage.clear()
  external.length = 0
  reads.length = 0
  stubMain()
  useAppStore.getState().setTabs([tab])
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
  vi.unstubAllGlobals()
})

async function render(path: string): Promise<void> {
  await act(async () => {
    root = createRoot(host)
    root.render(createElement(FileViewer, { source: { kind: 'local' }, path, tabId: 't1', onClose: () => undefined }))
  })
}

const until = (cond: () => boolean): Promise<void> => vi.waitFor(() => expect(cond()).toBe(true), { timeout: 2000 })

describe('Markdown в просмотрщике', () => {
  test('.md — отрендерен: заголовок, список, таблица, код с подсветкой, картинка', async () => {
    await render('C:\\p\\docs\\guide.md')
    await until(() => host.querySelector('[data-testid="viewer-markdown"]') !== null)
    const md = host.querySelector('[data-testid="viewer-markdown"]')!
    expect(md.querySelector('h2')?.textContent).toBe('Руководство')
    expect(md.querySelector('ul li')?.textContent).toBe('пункт')
    expect(md.querySelectorAll('table td')).toHaveLength(2)
    expect(md.querySelector('[data-testid="md-code"] .tok-keyword')?.textContent).toBe('const')
    expect(host.querySelector('[data-testid="viewer-text"]')).toBeNull()
    await until(() => host.querySelector('[data-testid="md-image"]') !== null)
    expect(reads).toContain('C:\\p\\docs\\img\\a.png')
  })

  test('«Просмотр / Текст» переключается и запоминается', async () => {
    await render('C:\\p\\docs\\guide.md')
    await until(() => host.querySelector('[data-testid="viewer-md-text"]') !== null)
    await act(async () => (host.querySelector('[data-testid="viewer-md-text"]') as HTMLButtonElement).click())
    expect(host.querySelector('[data-testid="viewer-text"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="viewer-markdown"]')).toBeNull()
    expect(loadMarkdownMode()).toBe('text')

    // The next markdown file opens the way this one was left.
    act(() => root?.unmount())
    await render('C:\\p\\docs\\other.md')
    await until(() => host.querySelector('[data-testid="viewer-text"]') !== null)
    expect(host.querySelector('[data-testid="viewer-md-text"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  test('ссылки: на файл — открыть в просмотрщике, http — во внешнем браузере', async () => {
    await render('C:\\p\\docs\\guide.md')
    await until(() => host.querySelector('[data-testid="md-file-link"]') !== null)
    await act(async () => (host.querySelector('[data-testid="md-file-link"]') as HTMLElement).click())
    expect(useAppStore.getState().layerByTab['t1']).toEqual({ kind: 'file', path: 'C:\\p\\docs\\other.md' })

    const web = [...host.querySelectorAll('a.md-link')].find((a) => a.textContent === 'сайт') as HTMLElement
    await act(async () => web.click())
    expect(external).toEqual(['https://example.com'])
  })

  test('не .md — по-прежнему текст, без переключателя', async () => {
    Object.assign(window.qclod, {
      readForViewer: async (): Promise<ViewerContent> => ({ kind: 'text', text: '# не заголовок', language: 'typescript', size: 3, truncated: false })
    })
    await render('C:\\p\\a.ts')
    await until(() => host.querySelector('[data-testid="viewer-text"]') !== null)
    expect(host.querySelector('[data-testid="viewer-md-preview"]')).toBeNull()
  })
})

describe('путь к .md в ленте', () => {
  test('клик открывает просмотр в слое панели, а не внешнюю программу', async () => {
    const target: ResolvedPath = { raw: 'docs/план.md', absPath: 'C:\\p\\docs\\план.md', isDir: false }
    Object.assign(window.qclod, { resolvePaths: async () => [target] })
    const opened: string[] = []
    Object.assign(window.qclod, { openPath: async (_t: string, p: string) => void opened.push(p) })
    await act(async () => {
      root = createRoot(host)
      root.render(createElement(LinkedText, { tabId: 't1', text: 'см. docs/план.md', resolved: new Map([['docs/план.md', target]]) }))
    })
    await act(async () => (host.querySelector('[data-testid="path-link"]') as HTMLElement).click())
    await until(() => useAppStore.getState().layerByTab['t1'] !== undefined)
    expect(useAppStore.getState().layerByTab['t1']).toEqual({ kind: 'file', path: 'C:\\p\\docs\\план.md' })
    expect(opened).toEqual([])
  })
})
