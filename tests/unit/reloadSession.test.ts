import { beforeEach, expect, test, vi } from 'vitest'
import { RELOAD_TEXTS, canReload, reloadSession, requestReload, useReloadAsk } from '../../src/renderer/app/reloadSession'
import { EMPTY_PANEL, useAppStore } from '../../src/renderer/state/useAppStore'
import { APP_ACTIONS } from '../../src/renderer/app/shortcuts'
import type { TabState } from '../../src/shared/types'

const initial = useAppStore.getState()
beforeEach(() => {
  useAppStore.setState(initial, true)
  useReloadAsk.getState().set(null)
})

const tab = (patch: Partial<TabState> = {}): TabState => ({
  id: 'a',
  cwd: 'C:\P',
  title: 'a',
  overrides: {},
  status: 'idle',
  badge: false,
  ...patch
})

function stub(): string[] {
  const calls: string[] = []
  vi.stubGlobal('window', {
    qclod: {
      reloadTab: async (id: string) => {
        calls.push(`reload:${id}`)
        return true
      },
      panel: async () => {
        calls.push('panel')
        return { rev: 3, data: { ...EMPTY_PANEL, model: 'та же' } }
      }
    }
  })
  return calls
}

test('«Перезапустить сессию» в простое — сразу, и панель берётся у новой сессии', async () => {
  const calls = stub()
  try {
    useAppStore.getState().setTabs([tab()])
    requestReload('a')
    await vi.waitFor(() => expect(calls).toEqual(['reload:a', 'panel']))
    expect(useReloadAsk.getState().tabId).toBeNull()
    expect(useAppStore.getState().panelByTab['a']?.model).toBe('та же')
  } finally {
    vi.unstubAllGlobals()
  }
})

test.each(['busy', 'waiting'] as const)('агент %s — сначала вопрос, перезапуск только по «да»', async (status) => {
  const calls = stub()
  try {
    useAppStore.getState().setTabs([tab({ status })])
    requestReload('a')
    expect(useReloadAsk.getState().tabId).toBe('a')
    expect(calls).toEqual([])
    await reloadSession('a')
    expect(calls).toEqual(['reload:a', 'panel'])
    expect(useReloadAsk.getState().tabId).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

test('серверный чат: кнопки нет, и строка Ctrl+K ничего не делает', () => {
  const calls = stub()
  try {
    const server = tab({ server: { hostId: 'h1' } })
    useAppStore.getState().setTabs([server])
    expect(canReload(server)).toBe(false)
    expect(canReload(tab())).toBe(true)
    requestReload('a')
    expect(calls).toEqual([])
    expect(useReloadAsk.getState().tabId).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

test('тексты и строка в Ctrl+K', () => {
  expect(RELOAD_TEXTS.title).toBe('Перезапустить сессию — Claude Code перезапустится и продолжит этот разговор')
  expect(RELOAD_TEXTS.ask).toBe('Агент работает. Перезапустить сейчас?')
  expect(APP_ACTIONS.find((a) => a.id === 'restart')?.label).toBe('Перезапустить сессию')
  // The old «Начать заново» keeps a row of its own.
  expect(APP_ACTIONS.some((a) => a.id === 'newSession')).toBe(true)
})
