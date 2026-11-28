// @vitest-environment jsdom
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { COPIED_MS, CopyButton } from '../../src/renderer/components/CopyButton'
import { Markdown } from '../../src/renderer/markdown/Markdown'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
const writeText = vi.fn(async (_: string) => undefined)

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
  vi.useRealTimers()
  host.remove()
})

async function mount(node: ReturnType<typeof createElement>): Promise<void> {
  await act(async () => {
    createRoot(host).render(node)
  })
}

describe('CopyButton', () => {
  test('копирует ровно переданный текст и на миг говорит «Скопировано»', async () => {
    const text = '# Заголовок\n\n- пункт\n\n```ts\nconst a = 1\n```\n'
    await mount(createElement(CopyButton, { text, label: 'Скопировать ответ' }))
    const button = host.querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('Скопировать ответ')

    await act(async () => button.click())
    expect(writeText.mock.calls).toEqual([[text]])
    expect(button.getAttribute('aria-label')).toBe('Скопировано')
    expect(button.classList.contains('is-copied')).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(COPIED_MS + 10)
    })
    expect(button.getAttribute('aria-label')).toBe('Скопировать ответ')
  })

  test('блок кода копирует только код, без ограждения и языка', async () => {
    await mount(createElement(Markdown, { text: 'Вот:\n\n```ts\nconst answer = 42\n```\n', tabId: 't' }))
    const button = host.querySelector<HTMLButtonElement>('[data-testid="md-copy"]')!
    expect(button.getAttribute('aria-label')).toBe('Скопировать код')
    await act(async () => button.click())
    expect(writeText).toHaveBeenCalledOnce()
    const copied = writeText.mock.calls[0]![0]
    expect(copied.trim()).toBe('const answer = 42')
    expect(copied).not.toContain('```')
  })
})
