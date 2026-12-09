import { serialize } from 'node:v8'
import { describe, expect, test } from 'vitest'
import { repairRibbon, repairRibbonItem } from '../../src/shared/ribbonRepair'
import { RibbonBuilder } from '../../src/shared/ribbon'
import { toolView } from '../../src/shared/toolView'
import type { RibbonItem } from '../../src/shared/types'

const QUESTION_INPUT = {
  questions: [
    {
      question: 'Which side?',
      header: 'Side',
      multiSelect: false,
      options: [
        { label: 'Left', description: 'Choose Left' },
        { label: 'Right', description: 'Choose Right' }
      ]
    }
  ]
}

/** What the real CLI (2.1.x, probed live for hotfix 1.0.5) writes for a question refused by «Стоп». */
const STOPPED_QUESTION = [
  { type: 'user', message: { role: 'user', content: 'спроси меня' } },
  {
    type: 'assistant',
    message: {
      id: 'msg_1',
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: QUESTION_INPUT }]
    }
  },
  {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
          is_error: true,
          tool_use_id: 'toolu_q'
        }
      ]
    }
  },
  { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }
]

describe('repairRibbonItem', () => {
  test('the item the old patch left (a question turned tool error, no name) is made whole and drawable', () => {
    const broken = {
      kind: 'toolError',
      id: 'r2',
      toolUseId: 'toolu_q',
      questions: QUESTION_INPUT.questions,
      answers: null,
      error: 'rejected'
    }
    const item = repairRibbonItem(broken)
    expect(item).toMatchObject({ kind: 'toolError', name: '', target: '', error: 'rejected' })
    expect(() => toolView(item as Extract<RibbonItem, { kind: 'toolError' }>)).not.toThrow()
  })

  test('a question with junk in it keeps only whole questions and options', () => {
    const item = repairRibbonItem({
      kind: 'question',
      id: 'q',
      toolUseId: 't',
      questions: [{ question: 'Где?', options: [{ label: 'Слева' }, null] }, 7],
      answers: 'нет'
    })
    expect(item).toMatchObject({
      questions: [{ question: 'Где?', header: '', options: [{ label: 'Слева', description: '' }] }],
      answers: null
    })
  })

  test('hopeless items are left out; whole items come back as they were', () => {
    const whole = { kind: 'agentText', id: 'a', text: 'привет', streaming: false }
    const out = repairRibbon([null, { kind: 'user' }, 'x', whole])
    expect(out).toEqual([whole])
    expect(out[0]).toBe(whole)
  })
})

describe('a chat stopped while a question was open', () => {
  test('replayed from its transcript, the question stays a question and the ribbon is plain data', () => {
    const b = new RibbonBuilder({ replay: true })
    for (const m of STOPPED_QUESTION) b.apply(m)
    b.finishReplay()
    const question = b.items.find((i) => i.kind === 'question')
    expect(question).toMatchObject({ kind: 'question', answers: null })
    expect(b.items.some((i) => i.kind === 'toolError')).toBe(false)
    // Every item is whole and clones cheaply (what the window gets over IPC).
    expect(repairRibbon(b.items)).toEqual(b.items)
    expect(serialize(b.items).length).toBeLessThan(10_000)
    expect(JSON.parse(JSON.stringify(b.items))).toEqual(b.items)
  })

  test('live: the same stream leaves the question open, never a nameless tool error', () => {
    const b = new RibbonBuilder()
    const changes = STOPPED_QUESTION.flatMap((m) => b.apply(m))
    for (const change of changes) {
      if (change.kind === 'update' && change.patch.kind !== undefined) {
        expect(change.patch).toHaveProperty('name')
      }
    }
    expect(b.items.find((i) => i.kind === 'question')).toBeDefined()
  })
})
