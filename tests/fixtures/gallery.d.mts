/** Types for the rendering gallery. The scenario lives in gallery.mjs. */

import type { FakeScript, FakeStep } from './fake-sdk/index.mjs'

/** What the gallery asks the person: two permissions, a question and a plan. */
export declare const GALLERY_ASKS: {
  allow: { name: string; input: { command: string; description: string } }
  deny: { name: string; input: { command: string; description: string } }
  question: string
  options: string[]
  plan: string
}

/** The first turn, played at once. */
export declare const GALLERY_STEPS: FakeStep[]

/** Every tool name the first turn calls as an ordinary card. */
export declare const GALLERY_TOOLS: string[]

/** The whole scenario: the first turn, then a limit on the next message. */
export declare const GALLERY_SCRIPT: FakeScript
