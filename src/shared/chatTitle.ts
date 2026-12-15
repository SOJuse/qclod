import { clip } from './format'

/** No chat title is longer than this, the person's own or an automatic one. */
export const MAX_TITLE = 200

/** How much of the first message an automatic title keeps. */
export const AUTO_TITLE_CHARS = 48

/** A title as it is kept: one line, single spaces, no control characters, at most MAX_TITLE. */
export function cleanTitle(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE).trim()
}

/**
 * The title a new chat takes from what the person wrote: the first line with
 * words in it, cut with an ellipsis. Null — nothing to name the chat by: an
 * empty message (attachments alone) or a slash command.
 */
export function titleFromMessage(text: string): string | null {
  // A title needs the message's beginning only: a pasted megabyte is not combed through for it.
  const line = text
    .slice(0, 4000)
    .split(/\r?\n/)
    .map((l) => cleanTitle(l))
    .find((l) => l !== '')
  if (!line || line.startsWith('/')) return null
  return clip(line, AUTO_TITLE_CHARS)
}
