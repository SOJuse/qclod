import { describe, expect, test, vi } from 'vitest'
import { alertNotification, alertPlan, attentionFrom, notifyIfNeeded, notificationFor, shouldRaiseWindowForPermission } from '@main/notifications'
import { DEFAULT_SETTINGS } from '@main/store/settingsStore'

const base = {
  tabTitle: 'мой проект',
  isWindowFocused: false,
  settings: DEFAULT_SETTINGS
}

describe('notificationFor', () => {
  test('окно в фокусе — уведомления нет', () => {
    expect(notificationFor({ ...base, isWindowFocused: true, status: 'idle' })).toBeNull()
  })

  test('агент ждёт ответа — уведомление есть и звучит', () => {
    const note = notificationFor({ ...base, status: 'waiting' })
    expect(note?.title).toContain('мой проект')
    expect(note?.silent).toBe(false)
  })

  test('агент закончил — уведомление есть', () => {
    expect(notificationFor({ ...base, status: 'idle' })).not.toBeNull()
  })

  test('сессия прервалась — тоже сообщаем', () => {
    // Silence here would leave the user waiting for an answer that will never
    // come.
    expect(notificationFor({ ...base, status: 'error' })?.body).toContain('прерв')
  })

  test('уведомления выключены — ничего', () => {
    expect(
      notificationFor({
        ...base,
        settings: { ...DEFAULT_SETTINGS, notificationsEnabled: false },
        status: 'waiting'
      })
    ).toBeNull()
  })

  test('звук выключен — уведомление беззвучное', () => {
    const note = notificationFor({
      ...base,
      settings: { ...DEFAULT_SETTINGS, soundEnabled: false },
      status: 'waiting'
    })
    expect(note?.silent).toBe(true)
  })

  test('работа и запуск уведомления не рождают', () => {
    expect(notificationFor({ ...base, status: 'busy' })).toBeNull()
    expect(notificationFor({ ...base, status: 'starting' })).toBeNull()
    expect(notificationFor({ ...base, status: 'stopped' })).toBeNull()
  })

  test('текст отличает ожидание от завершения', () => {
    const waiting = notificationFor({ ...base, status: 'waiting' })
    const idle = notificationFor({ ...base, status: 'idle' })
    expect(waiting?.body).not.toBe(idle?.body)
  })
})

describe('shouldRaiseWindowForPermission', () => {
  test('вкладка запроса активна — окно показывается', () => {
    expect(shouldRaiseWindowForPermission('t1', 't1')).toBe(true)
  })

  test('фоновая вкладка — окно не всплывает, остаются бейдж и уведомление', () => {
    expect(shouldRaiseWindowForPermission('t1', 't2')).toBe(false)
  })

  test('активной вкладки нет — не всплывает', () => {
    expect(shouldRaiseWindowForPermission(null, 't2')).toBe(false)
  })
})

describe('alertNotification', () => {
  test('alertNotification молчит при notificationsEnabled false', () => {
    const off = { ...DEFAULT_SETTINGS, notificationsEnabled: false }
    expect(alertPlan(off, 'Проект', 'Агент упал')).toBeNull()
    const activate = vi.fn()
    // Nothing is built, so Electron is not even asked.
    expect(() => alertNotification({ settings: off, title: 'Проект', body: 'x', onActivate: activate })).not.toThrow()
    expect(activate).not.toHaveBeenCalled()
  })

  test('при включённых — заголовок вкладки, звук по настройке', () => {
    const on = { ...DEFAULT_SETTINGS, notificationsEnabled: true, soundEnabled: false }
    expect(alertPlan(on, 'Проект', 'Агент упал')).toEqual({ title: 'Проект', body: 'Агент упал', silent: true })
  })
})

describe('текст и условия уведомления (1.1)', () => {
  const item = (o: object) => ({ id: Math.random().toString(), ...o }) as never

  test('заголовок «проект — готово» и первая строка ответа', () => {
    const n = notificationFor({ ...base, status: 'idle', line: '\n## Готово: правки внесены\nдетали' })
    expect(n?.title).toBe('мой проект — готово')
    expect(n?.body).toBe('Готово: правки внесены')
  })

  test('карточка: «проект — ждёт ответа» и вопрос', () => {
    const n = notificationFor({ ...base, status: 'waiting', line: 'Какой файл править?' })
    expect(n?.title).toBe('мой проект — ждёт ответа')
    expect(n?.body).toBe('Какой файл править?')
  })

  test('ход, начатый «продолжай», не уведомляет', () => {
    expect(notificationFor({ ...base, status: 'idle', auto: true })).toBeNull()
  })

  test('attentionFrom: открытая карточка вопроса и последний ответ хода', () => {
    const q = item({ kind: 'question', toolUseId: 'q1', questions: [{ question: 'Что делать?' }], answers: null })
    expect(attentionFrom([q], 'waiting')).toEqual({ key: 'card:q1', line: 'Что делать?' })
    const done = item({ kind: 'question', toolUseId: 'q1', questions: [], answers: {} })
    expect(attentionFrom([done], 'waiting')).toBeUndefined()
    const turn = [
      item({ kind: 'user', text: 'сделай', attachments: [] }),
      item({ kind: 'agentText', text: 'Сделано.\nещё', streaming: false })
    ]
    expect(attentionFrom(turn, 'idle')?.line).toBe('Сделано.\nещё')
    expect(attentionFrom(turn, 'idle')?.auto).toBeUndefined()
    const cont = [item({ kind: 'user', text: 'продолжай', attachments: [], auto: true }), turn[1]!]
    expect(attentionFrom(cont, 'idle')?.auto).toBe(true)
  })

  test('вызов Notification: один показ, клик активирует', () => {
    const shown: unknown[] = []
    let click: (() => void) | undefined
    const notifier = class {
      static isSupported = () => true
      constructor(p: unknown) {
        shown.push(p)
      }
      on(_: string, cb: () => void) {
        click = cb
      }
      show() {}
    } as never
    const onActivate = vi.fn()
    const give = (isActive: boolean) =>
      notifyIfNeeded({ settings: DEFAULT_SETTINGS, tab: { title: 'П' }, status: 'idle', isActive, line: 'ок', onActivate, notifier })
    give(false)
    give(true)
    expect(shown).toEqual([{ title: 'П — готово', body: 'ок', silent: false }])
    click?.()
    expect(onActivate).toHaveBeenCalled()
  })
})
