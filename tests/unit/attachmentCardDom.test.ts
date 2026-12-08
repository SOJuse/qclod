// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RibbonRow } from '../../src/renderer/components/RibbonItem'
import { clearPictureCache } from '../../src/renderer/components/attachments/useFilePicture'
import { useAppStore } from '../../src/renderer/state/useAppStore'
import type { RibbonItem } from '../../src/shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PIC = 'data:image/png;base64,iVBORw0KGgo='
const send: RibbonItem = {
  id: 's1',
  kind: 'tool',
  toolUseId: 'tu1',
  name: 'SendUserFile',
  target: '',
  summary: 'готово',
  detail: '',
  state: 'done',
  input: { paths: ['C:\\p\\one.png', 'C:\\p\\two.png', 'C:\\p\\notes.md'], caption: 'Результаты' }
}

let host: HTMLDivElement
let root: Root
const initial = useAppStore.getState()
const api = {
  resolvePaths: vi.fn(async (_t: string, raws: string[]) =>
    raws.map((raw) => ({ raw, absPath: raw, isDir: false }))
  ),
  previewFile: vi.fn(async (_t: string, path: string) =>
    path.endsWith('.png')
      ? { kind: 'ok', size: 2048, thumb: { dataUrl: PIC, width: 4, height: 4 } }
      : { kind: 'ok', size: 300 }
  ),
  readForViewer: vi.fn(async () => ({ kind: 'image', dataUrl: PIC, size: 9 })),
  openPath: vi.fn(async () => 'opened'),
  revealPath: vi.fn(async () => undefined),
  downloadAndOpen: vi.fn(async () => 'opened')
}

beforeEach(() => {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  clearPictureCache()
  useAppStore.setState(initial, true)
  ;(window as unknown as { qclod: unknown }).qclod = api
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete (window as { qclod?: unknown }).qclod
  Object.values(api).forEach((m) => m.mockClear())
  useAppStore.setState(initial, true)
})

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40))
    })
  }
}

function draw(item: RibbonItem): void {
  act(() => {
    root.render(
      createElement(RibbonRow, {
        item,
        byParent: new Map(),
        cwd: 'C:\\p',
        tabId: 't',
        onMeasure: () => undefined,
        answers: {} as never
      })
    )
  })
}

const all = (sel: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(sel)]
const key = (el: Element, k: string): void =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
  })

describe('карточка вложения в ленте', () => {
  test('SendUserFile: галерея из двух миниатюр и карточка .md; не свёрнутая карточка инструмента', async () => {
    draw(send)
    await settle()
    expect(document.querySelector('[data-testid="tool-card"]')).toBeNull()
    expect(all('[data-testid="attach-thumb"]')).toHaveLength(2)
    expect(all('[data-testid="attach-thumb"] img').map((i) => i.getAttribute('src'))).toEqual([PIC, PIC])
    const file = document.querySelector('[data-testid="attach-file"]')!
    expect(file.textContent).toContain('notes.md')
    expect(file.textContent).toContain('Markdown')
    expect(file.querySelector('[data-testid="attach-view"]')).not.toBeNull()
    expect(file.querySelector('[data-testid="attach-open"]')?.textContent).toBe('Открыть')
    expect(file.querySelector('[data-testid="attach-reveal"]')?.textContent).toBe('Показать в папке')
    expect(document.querySelector('.attach-head')?.textContent).toContain('Прислал 2 картинки и 1 файл')
  })

  test('«Посмотреть» открывает файл в панели; «Открыть» и «Показать в папке» идут через main', async () => {
    draw(send)
    await settle()
    act(() => document.querySelector<HTMLElement>('[data-testid="attach-view"]')!.click())
    expect(useAppStore.getState().layerByTab['t']).toEqual({ kind: 'file', path: 'C:\\p\\notes.md' })
    act(() => document.querySelector<HTMLElement>('[data-testid="attach-open"]')!.click())
    act(() => document.querySelector<HTMLElement>('[data-testid="attach-reveal"]')!.click())
    expect(api.openPath).toHaveBeenCalledWith('t', 'C:\\p\\notes.md')
    expect(api.revealPath).toHaveBeenCalledWith('t', 'C:\\p\\notes.md')
  })

  test('клик по миниатюре — полноэкранный просмотр; ←/→ листают; Esc закрывает', async () => {
    draw(send)
    await settle()
    act(() => all('[data-testid="attach-thumb"]')[0]!.click())
    await settle()
    const box = document.querySelector<HTMLElement>('[data-testid="lightbox"]')!
    expect(box.getAttribute('role')).toBe('dialog')
    expect(box.getAttribute('aria-modal')).toBe('true')
    expect(document.querySelector('[data-testid="lightbox-name"]')?.textContent).toBe('one.png')
    expect(document.querySelector('[data-testid="lightbox-count"]')?.textContent).toBe('1 из 2')
    key(box, 'ArrowRight')
    expect(document.querySelector('[data-testid="lightbox-name"]')?.textContent).toBe('two.png')
    key(box, 'ArrowRight')
    expect(document.querySelector('[data-testid="lightbox-name"]')?.textContent).toBe('one.png')
    key(box, 'ArrowLeft')
    expect(document.querySelector('[data-testid="lightbox-name"]')?.textContent).toBe('two.png')
    for (const id of ['lightbox-open', 'lightbox-reveal', 'lightbox-copy']) {
      expect(document.querySelector(`[data-testid="${id}"]`)).not.toBeNull()
    }
    act(() => document.querySelector<HTMLElement>('[data-testid="lightbox-reveal"]')!.click())
    expect(api.revealPath).toHaveBeenCalledWith('t', 'C:\\p\\two.png')
    key(box, 'Escape')
    expect(document.querySelector('[data-testid="lightbox"]')).toBeNull()
  })

  test('картинка из результата инструмента (скриншот) — миниатюра без файла', async () => {
    draw({
      id: 'm1',
      kind: 'tool',
      toolUseId: 'tu2',
      name: 'mcp__browser__screenshot',
      target: '',
      summary: '',
      detail: '',
      state: 'done',
      images: [{ mediaType: 'image/png', dataUrl: PIC }]
    })
    await settle()
    expect(all('[data-testid="attach-thumb"]')).toHaveLength(1)
    act(() => all('[data-testid="attach-thumb"]')[0]!.click())
    expect(document.querySelector('[data-testid="lightbox-image"]')?.getAttribute('src')).toBe(PIC)
    expect(document.querySelector('[data-testid="lightbox-open"]')).toBeNull()
    expect(document.querySelector('[data-testid="lightbox-count"]')).toBeNull()
  })

  test('путь к картинке в тексте ответа — галерея под текстом, если файл есть', async () => {
    draw({ id: 'a1', kind: 'agentText', text: 'Снимок лежит в `C:\\p\\shot.png`.', streaming: false })
    await settle()
    expect(all('[data-testid="attach-thumb"]')).toHaveLength(1)
  })

  test('файл не найден — карточка говорит об этом и без кнопок', async () => {
    api.resolvePaths.mockImplementation(async (_t, raws) => raws.map(() => null) as never)
    draw({ ...send, input: { path: 'C:\\p\\ghost.pdf' } } as RibbonItem)
    await settle()
    const file = document.querySelector('[data-testid="attach-file"]')!
    expect(file.textContent).toContain('Файла нет')
    expect(file.querySelector('button')).toBeNull()
  })
})
