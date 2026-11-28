import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { sdkQueryOptions } from '../../src/main/agent/sdkDriver'
import type { RibbonChange } from '../../src/shared/types'

/**
 * 1.0.3: a message typed on the phone through Remote Control. With
 * --replay-user-messages the CLI hands back every user message it takes as
 * `isReplay`; the first line is a live capture (CLI 2.1.317, haiku) of
 * Qclod's own message coming back under the uuid it was sent with, the rest
 * the same shape under uuids Qclod never sent — what the bridge's messages
 * become (the CLI's onInboundMessage → queue → replay).
 */
const frames = readFileSync(join(__dirname, '../fixtures/remote-replay.jsonl'), 'utf8')
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l) as Record<string, unknown>)

const users = (changes: RibbonChange[]) =>
  changes.flatMap((c) => (c.kind === 'append' && c.item.kind === 'user' ? [c.item] : []))

describe('сообщения с телефона (Remote Control) в ленте', () => {
  test('CLI запускается с --replay-user-messages, флаги пользователя на месте', () => {
    const options = sdkQueryOptions({ cwd: 'C:\p', executablePath: 'claude', extraArgs: { verbose: null } } as never, (async () => ({})) as never)
    expect(options['extraArgs']).toEqual({ 'replay-user-messages': null, verbose: null })
    const bare = sdkQueryOptions({ cwd: 'C:\p', executablePath: 'claude' } as never, (async () => ({})) as never)
    expect(bare['extraArgs']).toEqual({ 'replay-user-messages': null })
  })

  test('своё сообщение возвращается под своим uuid — второго пузыря нет; чужое — пузырь «с телефона»', () => {
    const b = new RibbonBuilder()
    // Qclod's own, shown when it was sent.
    b.addUser('Say just: hi', [], 'Say just: hi', '7b23a8ab-9262-4543-8346-14017eb193f8')
    const shown = frames.map((f) => users(b.apply(f)))
    expect(shown[0]).toEqual([])
    expect(shown[1]).toMatchObject([{ kind: 'user', text: 'проверь тесты, пожалуйста', remote: true }])
    // No origin at all: still a person's, still from the phone.
    expect(shown[2]).toMatchObject([{ kind: 'user', text: 'ок', remote: true }])
    // A peer session's message is no bubble of the person's.
    expect(shown[3]).toEqual([])
    expect(b.items.filter((i) => i.kind === 'user').map((i) => i.text)).toEqual([
      'Say just: hi',
      'проверь тесты, пожалуйста',
      'ок'
    ])
  })

  test('сверка по uuid, не по тексту: «ок» с телефона — не эхо только что отправленного «ок»', () => {
    const b = new RibbonBuilder()
    b.addUser('ок', [], 'ок', 'мой-uuid')
    expect(users(b.apply({ ...frames[2]!, uuid: 'с-телефона' }))).toMatchObject([{ text: 'ок', remote: true }])
    // Its own replay comes after: still no second bubble.
    expect(users(b.apply({ ...frames[2]!, uuid: 'мой-uuid' }))).toEqual([])
  })

  test('сообщение из очереди: uuid отмечен при отправке, его повтор — не пузырь, даже если пузырь ещё не показан', () => {
    const b = new RibbonBuilder()
    b.noteSent('в-очереди')
    expect(users(b.apply({ ...frames[1]!, uuid: 'в-очереди' }))).toEqual([])
  })

  test('повтор истории при открытии — без пометки «с телефона»', () => {
    const b = new RibbonBuilder({ replay: true })
    const [item] = users(b.apply(frames[1]!))
    expect(item?.remote).toBeUndefined()
  })
})
