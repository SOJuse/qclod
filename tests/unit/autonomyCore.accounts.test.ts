import { describe, expect, test, vi } from 'vitest'
import { harness, HOUR, type Harness } from './autonomyHarness'
import { LIMIT_CONTINUES_MAX } from '../../src/core/autonomy/constants'

// Учётки: at a limit the core asks whether the chat can move to another account.

const rejected = (resetsAtMs: number): unknown => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'rejected', resetsAt: resetsAtMs / 1000, rateLimitType: 'five_hour' }
})
const result = (isError: boolean): unknown => ({ type: 'result', is_error: isError })

function hitLimit(h: Harness, inMs = HOUR): void {
  h.core.handle({ type: 'status', status: 'busy' })
  h.core.handle({ type: 'sdk', message: rejected(h.clock.now() + inMs) })
  h.core.handle({ type: 'sdk', message: result(true) })
  h.core.handle({ type: 'status', status: 'idle' })
}

describe('AutonomyCore: учётки при лимите', () => {
  test('можно переключиться — switchAccount вместо ожидания, на processUp — «продолжай»', () => {
    const can = vi.fn(() => true)
    const h = harness({ canSwitchAccount: can })
    h.core.handle({ type: 'processUp', carried: 0 })
    h.clear()
    hitLimit(h)
    expect(can).toHaveBeenCalledWith({ resetsAt: h.clock.now() + HOUR, weekly: false })
    expect(h.commands()).toEqual([{ type: 'switchAccount', resetsAt: h.clock.now() + HOUR, weekly: false }])
    // No wait, no limitWait notice: the move says it.
    expect(h.notices()).toEqual([])
    expect(h.core.view.limitWait).toBeNull()
    expect(h.core.record.working).toBe(true)
    h.core.handle({ type: 'processUp', carried: 0 })
    expect(h.commands().at(-1)).toEqual({ type: 'sendContinue', reason: 'limit' })
    // Once.
    h.core.handle({ type: 'processUp', carried: 0 })
    expect(h.commands().filter((c) => c.type === 'sendContinue')).toHaveLength(1)
  })

  test('нельзя переключиться — ждёт сброса, как раньше', () => {
    const h = harness({ canSwitchAccount: () => false })
    h.core.handle({ type: 'processUp', carried: 0 })
    h.clear()
    hitLimit(h)
    expect(h.commands()).toEqual([])
    expect(h.notices()[0]!.notice.kind).toBe('limitWait')
  })

  test('без учёток (сервер) — ничего не спрашивает', () => {
    const h = harness()
    h.core.handle({ type: 'processUp', carried: 0 })
    hitLimit(h)
    expect(h.notices()[0]!.notice.kind).toBe('limitWait')
  })

  test('переключиться не вышло — switchFailed: ждёт сброса этой учётки', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    hitLimit(h)
    h.clear()
    h.core.handle({ type: 'switchFailed', resetsAt: h.clock.now() + HOUR, weekly: false })
    expect(h.notices()[0]!.notice.kind).toBe('limitWait')
    expect(h.core.view.limitWait).not.toBeNull()
    // The next process carries on nothing by itself: the wait will.
    h.core.handle({ type: 'processUp', carried: 0 })
    expect(h.commands()).toEqual([])
  })

  test('новый разговор (clean) после переключения — без «продолжай»', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    hitLimit(h)
    h.clear()
    h.core.handle({ type: 'processUp', carried: 0, clean: true })
    expect(h.commands()).toEqual([])
  })

  test('человек написал до нового процесса — его сообщение, не «продолжай»', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    hitLimit(h)
    h.clear()
    h.core.handle({ type: 'personActed' })
    h.core.handle({ type: 'processUp', carried: 1 })
    expect(h.commands()).toEqual([])
  })

  test('переключения считаются в «подряд без человека»: на следующем лимите — сдаётся', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    for (let i = 0; i < LIMIT_CONTINUES_MAX; i++) {
      hitLimit(h)
      h.core.handle({ type: 'processUp', carried: 0 })
    }
    h.clear()
    hitLimit(h)
    expect(h.commands()).toEqual([])
    expect(h.notices()[0]!.notice.kind).toBe('limitGaveUp')
  })
})
