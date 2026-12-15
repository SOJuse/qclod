// @vitest-environment jsdom
import { createElement } from 'react'
import { act } from 'react-dom/test-utils'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { StickyOpenProvider, useStickyOpen } from '@renderer/chat/stickyOpen'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Row({ id, initial = false }: { id: string; initial?: boolean }): JSX.Element {
  const [open, setOpen] = useStickyOpen(id, initial)
  return createElement('button', { 'data-open': String(open), onClick: () => setOpen(!open) }, id)
}

describe('раскрытая строка ленты помнит себя', () => {
  let host: HTMLDivElement
  beforeEach(() => {
    host = document.createElement('div')
    document.body.append(host)
  })
  afterEach(() => host.remove())

  const draw = (store: Map<string, boolean> | null, id: string, initial = false): (() => void) => {
    const root = createRoot(host)
    const row = createElement(Row, { id, initial })
    act(() => root.render(store ? createElement(StickyOpenProvider, { value: store }, row) : row))
    return () => act(() => root.unmount())
  }
  const button = (): HTMLButtonElement => host.querySelector('button')!

  test('ушла из окна ленты и вернулась — открыта, как оставили', () => {
    const store = new Map<string, boolean>()
    const gone = draw(store, 'tool:1')
    expect(button().dataset['open']).toBe('false')
    act(() => button().click())
    expect(button().dataset['open']).toBe('true')
    gone()
    draw(store, 'tool:1')
    expect(button().dataset['open']).toBe('true')
  })

  test('закрытая руками карточка с ошибкой не раскрывается заново', () => {
    const store = new Map<string, boolean>()
    const gone = draw(store, 'tool:2', true)
    expect(button().dataset['open']).toBe('true')
    act(() => button().click())
    gone()
    draw(store, 'tool:2', true)
    expect(button().dataset['open']).toBe('false')
  })

  test('у каждой строки своё состояние', () => {
    const store = new Map<string, boolean>()
    const gone = draw(store, 'tool:1')
    act(() => button().click())
    gone()
    draw(store, 'tool:3')
    expect(button().dataset['open']).toBe('false')
  })

  test('без ленты вокруг работает как обычное состояние', () => {
    draw(null, 'tool:1')
    act(() => button().click())
    expect(button().dataset['open']).toBe('true')
  })
})
