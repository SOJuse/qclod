import { describe, expect, test } from 'vitest'
import { harness, HOUR, type Harness } from './autonomyHarness'
import { LIMIT_CONTINUES_MAX, SWITCH_PROBE_SILENCE_MS } from '../../src/core/autonomy/constants'
import { SWITCH_PROBE_TEXTS } from '../../src/core/autonomy/texts'

// Учётки: after the move at a limit the new account is on probation until its first turn ends.

const rejected = (resetsAtMs: number): unknown => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'rejected', resetsAt: resetsAtMs / 1000, rateLimitType: 'five_hour' }
})
const result = (isError: boolean, subtype = 'success'): unknown => ({ type: 'result', is_error: isError, subtype })
const sdk = (h: Harness, message: unknown): void => h.core.handle({ type: 'sdk', message })

/** A limit on the first account, the move, the new process up: «продолжай» has gone. */
function moved(h: Harness): { resetsAt: number } {
  const resetsAt = h.clock.now() + HOUR
  h.core.handle({ type: 'processUp', carried: 0 })
  h.core.handle({ type: 'status', status: 'busy' })
  sdk(h, rejected(resetsAt))
  sdk(h, result(true))
  h.core.handle({ type: 'status', status: 'idle' })
  h.core.handle({ type: 'processUp', carried: 0 })
  expect(h.commands().at(-1)).toEqual({ type: 'sendContinue', reason: 'limit' })
  h.clear()
  return { resetsAt }
}

describe('AutonomyCore: проба учётки после переключения', () => {
  test('первый ход прошёл — проба снята, хосту сказано', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    expect(h.core.switchPending).toBe(true)
    sdk(h, { type: 'assistant' })
    sdk(h, result(false))
    expect(h.commands()).toEqual([{ type: 'switchSettled' }])
    expect(h.core.switchPending).toBe(false)
    // Later errors are the chat's own, not the switch's.
    sdk(h, result(true))
    expect(h.commands()).toEqual([{ type: 'switchSettled' }])
  })

  test('первый ход кончился ошибкой не про лимит — switchAccount с причиной, «продолжай» уйдёт снова', () => {
    const h = harness({ canSwitchAccount: () => true })
    const { resetsAt } = moved(h)
    sdk(h, { type: 'assistant', error: 'authentication_failed' })
    sdk(h, result(true))
    h.core.handle({ type: 'status', status: 'idle' })
    expect(h.commands()).toEqual([
      { type: 'switchAccount', resetsAt, weekly: false, failed: { reason: SWITCH_PROBE_TEXTS.turnError('authentication_failed') } }
    ])
    expect(h.notices()).toEqual([])
    // Still work to carry on.
    expect(h.core.record.working).toBe(true)
    h.core.handle({ type: 'processUp', carried: 0 })
    expect(h.commands().at(-1)).toEqual({ type: 'sendContinue', reason: 'limit' })
  })

  test('ошибка без кода — причина общая; исчерпанные ходы — не провал', () => {
    const a = harness({ canSwitchAccount: () => true })
    moved(a)
    sdk(a, result(true, 'error_during_execution'))
    expect(a.commands()[0]).toMatchObject({ type: 'switchAccount', failed: { reason: SWITCH_PROBE_TEXTS.turnFailed } })

    const b = harness({ canSwitchAccount: () => true })
    moved(b)
    sdk(b, result(true, 'error_max_turns'))
    expect(b.commands()).toEqual([{ type: 'switchSettled' }])
  })

  test('снова лимит под новой учёткой — прежний путь: следующая учётка, без failed', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    const again = h.clock.now() + 2 * HOUR
    sdk(h, rejected(again))
    sdk(h, result(true))
    expect(h.commands()).toEqual([{ type: 'switchAccount', resetsAt: again, weekly: false }])
  })

  test('других учёток нет — switchFailed: ждёт первый лимит, «продолжай» в новый процесс не идёт', () => {
    const h = harness({ canSwitchAccount: () => true })
    const { resetsAt } = moved(h)
    sdk(h, result(true))
    h.clear()
    h.core.handle({ type: 'switchFailed', resetsAt, weekly: false })
    expect(h.notices()[0]!.notice).toMatchObject({ kind: 'limitWait', resetsAt })
    // Back under the first account.
    h.core.handle({ type: 'processUp', carried: 0 })
    expect(h.commands()).toEqual([])
    expect(h.core.view.limitWait).not.toBeNull()
  })

  test('процесс умер, не представившись (switchDied), — провал пробы с причиной хоста', () => {
    const h = harness({ canSwitchAccount: () => true })
    const { resetsAt } = moved(h)
    h.core.handle({ type: 'switchDied', reason: 'нет входа' })
    expect(h.commands()).toEqual([{ type: 'switchAccount', resetsAt, weekly: false, failed: { reason: 'нет входа' } }])
    expect(h.core.switchPending).toBe(true)
  })

  test('умер ещё при запуске под новой учёткой, до «продолжай», — тоже провал пробы', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    const resetsAt = h.clock.now() + HOUR
    sdk(h, rejected(resetsAt))
    sdk(h, result(true))
    h.clear()
    expect(h.core.switchPending).toBe(true)
    h.core.handle({ type: 'switchDied' })
    expect(h.commands()).toEqual([
      { type: 'switchAccount', resetsAt, weekly: false, failed: { reason: SWITCH_PROBE_TEXTS.died } }
    ])
  })

  test('switchDied вне пробы — ничего', () => {
    const h = harness({ canSwitchAccount: () => true })
    h.core.handle({ type: 'processUp', carried: 0 })
    h.clear()
    h.core.handle({ type: 'switchDied', reason: 'x' })
    expect(h.out).toEqual([])
  })

  test('процесс упал во время пробы — не перезапуск, а следующая учётка', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    h.core.handle({ type: 'status', status: 'busy' })
    h.core.handle({ type: 'processDied', cause: 'crash' })
    expect(h.commands()).toHaveLength(1)
    expect(h.commands()[0]).toMatchObject({ type: 'switchAccount', failed: { reason: SWITCH_PROBE_TEXTS.died } })
    expect(h.notices()).toEqual([])

    const login = harness({ canSwitchAccount: () => true })
    moved(login)
    login.core.handle({ type: 'processDied', cause: 'login' })
    expect(login.commands()[0]).toMatchObject({ type: 'switchAccount', failed: { reason: SWITCH_PROBE_TEXTS.notLoggedIn } })
  })

  test('тишина 90 секунд после «продолжай» — провал пробы', () => {
    const h = harness({ canSwitchAccount: () => true })
    const { resetsAt } = moved(h)
    h.clock.advance(SWITCH_PROBE_SILENCE_MS - 1)
    expect(h.commands()).toEqual([])
    h.clock.advance(1)
    expect(h.commands()).toEqual([
      { type: 'switchAccount', resetsAt, weekly: false, failed: { reason: SWITCH_PROBE_TEXTS.silent } }
    ])
  })

  test('хоть один кадр от процесса — сторож тишины снят: долгий ход не провал', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    h.clock.advance(1000)
    sdk(h, { type: 'system', subtype: 'init' })
    h.clock.advance(10 * SWITCH_PROBE_SILENCE_MS)
    expect(h.commands()).toEqual([])
    expect(h.core.switchPending).toBe(true)
  })

  test('проспали срок — сторож срабатывает по пробуждении', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    h.clock.jump(SWITCH_PROBE_SILENCE_MS + 5)
    h.core.handle({ type: 'systemResumed' })
    expect(h.commands()[0]).toMatchObject({ type: 'switchAccount', failed: { reason: SWITCH_PROBE_TEXTS.silent } })
  })

  test('человек вмешался — проба снята: ни сторожа, ни переключений', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    h.core.handle({ type: 'personActed' })
    expect(h.core.switchPending).toBe(false)
    h.clock.advance(2 * SWITCH_PROBE_SILENCE_MS)
    sdk(h, result(true))
    h.core.handle({ type: 'switchDied' })
    expect(h.commands()).toEqual([])
  })

  test('провалы считаются в «подряд без человека»: после предела — сдаётся', () => {
    const h = harness({ canSwitchAccount: () => true })
    moved(h)
    // The move itself was the first carry-on; each failed probe is one more.
    for (let i = 1; i < LIMIT_CONTINUES_MAX; i++) {
      sdk(h, result(true))
      expect(h.commands().at(-1)).toMatchObject({ type: 'switchAccount', failed: {} })
      h.core.handle({ type: 'processUp', carried: 0 })
    }
    h.clear()
    sdk(h, result(true))
    expect(h.commands()).toEqual([])
    expect(h.notices().map((n) => n.notice.kind)).toEqual(['limitGaveUp'])
    expect(h.core.view.gaveUp).toBe('limits')
    expect(h.core.switchPending).toBe(false)
    expect(h.core.record.working).toBeUndefined()
  })
})
