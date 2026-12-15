import { useMemo, type Ref } from 'react'
import type { DiffHunk } from '../../../shared/toolView'
import { lines as linesWord } from '../../../shared/format'
import { highlight, type Token } from '../../markdown/highlight'
import { languageOf } from '../viewer/language'

/** A diff longer than this is cut, with a count of what is left: the window stays quick. */
export const MAX_DIFF_LINES = 400
/** A line longer than this (minified code, a data blob) is shown without syntax colour. */
const MAX_COLOURED_LINE = 2000

type Row =
  | { kind: 'line'; type: 'add' | 'del' | 'ctx'; oldNo: string; newNo: string; text: string; tokens?: Token[] }
  | { kind: 'note'; text: string }
  | { kind: 'gap'; text: string }

/**
 * The rows a diff draws, at most MAX_DIFF_LINES changed or context lines of
 * them; nothing past that budget is numbered or coloured. Between two hunks
 * that are not adjacent sits a row saying how much lies unchanged between
 * them — or, when the line numbers are not the file's (`numbers` false),
 * that the next change begins.
 */
export function diffRows(
  hunks: DiffHunk[],
  language: string,
  numbers: boolean
): { groups: Row[][]; hidden: number } {
  let budget = MAX_DIFF_LINES
  let hidden = 0
  /** The first old line after the hunk before. */
  let oldEnd: number | null = null
  const groups: Row[][] = []
  for (const hunk of hunks) {
    let oldNo = hunk.oldStart
    let newNo = hunk.newStart
    const rows: Row[] = []
    for (const line of hunk.lines) {
      const sign = line[0]
      if (sign === '\\') {
        if (budget > 0) rows.push({ kind: 'note', text: line.slice(1).trim() })
        continue
      }
      if (budget <= 0) {
        hidden++
        continue
      }
      budget--
      const text = line.slice(1)
      const tokens = language !== '' && text.length <= MAX_COLOURED_LINE ? highlight(text, language)[0] : undefined
      const coloured = tokens ? { tokens } : {}
      if (sign === '+') rows.push({ kind: 'line', type: 'add', oldNo: '', newNo: String(newNo++), text, ...coloured })
      else if (sign === '-') rows.push({ kind: 'line', type: 'del', oldNo: String(oldNo++), newNo: '', text, ...coloured })
      else rows.push({ kind: 'line', type: 'ctx', oldNo: String(oldNo++), newNo: String(newNo++), text, ...coloured })
    }
    if (rows.length > 0) {
      if (groups.length > 0) {
        const gap = oldEnd === null ? 0 : hunk.oldStart - oldEnd
        if (!numbers) groups.push([{ kind: 'gap', text: 'следующая правка' }])
        else if (gap > 0) groups.push([{ kind: 'gap', text: `${linesWord(gap)} без изменений` }])
      }
      groups.push(rows)
    }
    oldEnd = oldNo
  }
  return { groups, hidden }
}

/**
 * A change line by line: old and new line numbers, the sign, the text in the
 * file's syntax colours (the language is read from `path`, or given).
 *
 * Added and removed lines are told apart by the sign and the gutter numbers as
 * well as by their tint, so the diff still reads without colour. A diff's own
 * note («\ No newline at end of file») is shown dimmed and takes no number.
 */
export function DiffView({
  hunks,
  path = '',
  language,
  numbers = true,
  whole = false,
  boxRef
}: {
  hunks: DiffHunk[]
  /** The changed file: its extension picks the syntax colours. */
  path?: string
  /** Overrides what the path says. */
  language?: string
  /** False when the hunks' line numbers are not the file's: the gutter is left out. */
  numbers?: boolean
  /** No height limit. */
  whole?: boolean
  boxRef?: Ref<HTMLDivElement>
}): JSX.Element {
  const lang = language ?? languageOf(path)
  const { groups, hidden } = useMemo(() => diffRows(hunks, lang, numbers), [hunks, lang, numbers])

  return (
    <div
      ref={boxRef}
      className={`diff${numbers ? '' : ' is-unnumbered'}${whole ? ' is-whole' : ''}`}
      data-testid="tool-diff"
    >
      {groups.map((rows, g) =>
        rows[0]!.kind === 'gap' ? (
          <div className="diff-gap" data-testid="diff-gap" key={g}>
            {rows[0]!.text}
          </div>
        ) : (
          <div className="diff-hunk" key={g}>
            {rows.map((row, i) =>
              row.kind === 'line' ? (
                <DiffLine
                  key={i}
                  kind={row.type}
                  oldNo={row.oldNo}
                  newNo={row.newNo}
                  sign={row.type === 'add' ? '+' : row.type === 'del' ? '−' : ''}
                  text={row.text}
                  {...(row.tokens ? { tokens: row.tokens } : {})}
                />
              ) : (
                <div key={i} className="diff-note">
                  {row.text}
                </div>
              )
            )}
          </div>
        )
      )}
      {hidden > 0 && <div className="diff-note">и ещё {linesWord(hidden)}</div>}
    </div>
  )
}

/** One row of a diff; `tokens` (syntax colour) replace the plain text when given. */
export function DiffLine({
  kind,
  oldNo,
  newNo,
  sign,
  text,
  tokens
}: {
  kind: 'add' | 'del' | 'ctx'
  oldNo: string
  newNo: string
  sign: string
  text: string
  tokens?: Token[]
}): JSX.Element {
  return (
    <div className={`diff-line is-${kind}`}>
      <span className="diff-no">{oldNo}</span>
      <span className="diff-no">{newNo}</span>
      <span className="diff-sign" aria-hidden="true">
        {sign}
      </span>
      <span className="diff-text">
        {tokens
          ? tokens.map((t, i) => (
              <span key={i} className={`tok-${t.kind}`}>
                {t.text}
              </span>
            ))
          : text}
      </span>
    </div>
  )
}
