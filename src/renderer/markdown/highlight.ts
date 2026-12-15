/**
 * Enough syntax colour to read code at a glance.
 *
 * Not a parser for any language: a tokeniser that knows strings, comments,
 * numbers and a pool of keywords, with a small table of comment and string
 * rules per language family. A language it does not know gets no comment
 * guessing; no language at all gets next to nothing — `#fff`, «don't» and a
 * Markdown heading in a snippet are not code. It costs no dependency, which
 * matters in a packaged app.
 *
 * What spans lines (a block comment, a Python docstring, a template literal)
 * is carried from line to line as a state; one left open at the end — the
 * agent is still writing — colours to the end.
 */

export type TokenKind = 'plain' | 'string' | 'comment' | 'number' | 'keyword' | 'type' | 'punct'

export interface Token {
  kind: TokenKind
  text: string
}

/** What a line begins inside: 0 — code; n — the language's n-th multi-line construct, still open. */
export type HighlightState = number

export const HIGHLIGHT_START: HighlightState = 0

const KEYWORDS: ReadonlySet<string> = new Set([
  'abstract', 'any', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const',
  'continue', 'def', 'default', 'del', 'delete', 'do', 'elif', 'else', 'end', 'enum', 'export',
  'extends', 'False', 'false', 'finally', 'fn', 'for', 'from', 'func', 'function', 'go', 'if',
  'implements', 'import', 'in', 'instanceof', 'interface', 'is', 'lambda', 'let', 'match',
  'mod', 'mut', 'namespace', 'new', 'nil', 'none', 'None', 'not', 'null', 'or', 'package',
  'pass', 'private', 'protected', 'public', 'pub', 'raise', 'readonly', 'return', 'select',
  'self', 'static', 'struct', 'super', 'switch', 'then', 'this', 'throw', 'True', 'true', 'try',
  'type', 'typeof', 'use', 'using', 'var', 'void', 'while', 'with', 'yield', 'and', 'elseif',
  'echo', 'fi', 'esac', 'done', 'local', 'set', 'unset', 'exit'
])

/** Data formats have values, not statements: prose in a YAML value is not full of keywords. */
const LITERALS: ReadonlySet<string> = new Set(['true', 'false', 'null', 'True', 'False', 'yes', 'no', 'on', 'off'])

/** Compared in lower case: SQL is written either way. */
const SQL_WORDS: ReadonlySet<string> = new Set([
  'select', 'from', 'where', 'and', 'or', 'not', 'null', 'is', 'in', 'as', 'on', 'join', 'left',
  'right', 'inner', 'outer', 'full', 'cross', 'group', 'by', 'order', 'having', 'limit', 'offset',
  'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'alter', 'drop', 'table',
  'index', 'view', 'primary', 'key', 'foreign', 'references', 'unique', 'default', 'constraint',
  'union', 'all', 'distinct', 'case', 'when', 'then', 'else', 'end', 'exists', 'between', 'like',
  'asc', 'desc', 'with', 'returning', 'begin', 'commit', 'rollback', 'if', 'true', 'false'
])

const TYPES: ReadonlySet<string> = new Set([
  'boolean', 'bool', 'byte', 'char', 'double', 'float', 'int', 'int32', 'int64', 'long',
  'number', 'object', 'Promise', 'Record', 'string', 'str', 'symbol', 'uint', 'unknown',
  'Array', 'Map', 'Set', 'List', 'Dict', 'Option', 'Result', 'Vec'
])

/** Something that may run over lines: a block comment or a multi-line string. */
interface Span {
  open: string
  close: string
  kind: 'comment' | 'string'
  /** The character that makes the next one literal inside it; '' — none. */
  escape: string
}

interface Rules {
  /** Line comment openers. */
  line: string[]
  spans: Span[]
  /** Characters that open a string ending on the same line. */
  quotes: string
  /** The escape character inside those strings; '' — none. */
  escape: string
  /** `'` is a character literal (`'a'`, `'\n'`), so a Rust lifetime `'a` opens nothing. */
  charLiteral: boolean
  /** A `"` with no pair on its line colours to the line's end: the agent is mid-string. */
  openDouble: boolean
  /** `#include`, `#region`: a directive, not a comment. */
  directive: boolean
  /** `//` straight after a colon is an address (`url(http://…)`), not a comment. */
  slashAfterColon: boolean
  words: ReadonlySet<string> | null
  /** Keywords are matched in lower case. */
  foldCase: boolean
  /** Known type names and Capitalised words read as types. */
  types: boolean
  punct: boolean
  /** Every character something above can start with: the rest is skipped at once. */
  starts: string
}

const C_BLOCK: Span = { open: '/*', close: '*/', kind: 'comment', escape: '' }

function rules(part: Partial<Rules>): Rules {
  const made: Rules = {
    line: [],
    spans: [],
    quotes: '"\'',
    escape: '\\',
    charLiteral: false,
    openDouble: true,
    directive: false,
    slashAfterColon: false,
    words: KEYWORDS,
    foldCase: false,
    types: true,
    punct: true,
    starts: '',
    ...part
  }
  made.starts =
    made.quotes + made.line.map((m) => m[0]).join('') + made.spans.map((s) => s.open[0]).join('') + (made.directive ? '#' : '')
  return made
}

/** No language named, or one that is prose: closed "strings" and numbers, nothing guessed. */
const PLAIN = rules({ quotes: '"', openDouble: false, words: null, types: false, punct: false })
/** A language this table does not know: words and strings, no comment guessing. */
const GENERIC = rules({})

const C_LIKE = rules({ line: ['//'], spans: [C_BLOCK], charLiteral: true })
const C_DIRECTIVES = rules({ line: ['//'], spans: [C_BLOCK], charLiteral: true, directive: true })
const SCRIPT = rules({ line: ['//'], spans: [C_BLOCK, { open: '`', close: '`', kind: 'string', escape: '\\' }] })
const GO = rules({ line: ['//'], spans: [C_BLOCK, { open: '`', close: '`', kind: 'string', escape: '' }], charLiteral: true })
const PHP = rules({ line: ['//', '#'], spans: [C_BLOCK] })
const PYTHON = rules({
  line: ['#'],
  spans: [
    { open: '"""', close: '"""', kind: 'string', escape: '\\' },
    { open: "'''", close: "'''", kind: 'string', escape: '\\' }
  ]
})
const HASH = rules({ line: ['#'] })
const HASH_DATA = rules({ line: ['#'], words: LITERALS, types: false })
const POWERSHELL = rules({ line: ['#'], spans: [{ open: '<#', close: '#>', kind: 'comment', escape: '' }], escape: '`' })
const CSS = rules({ spans: [C_BLOCK], words: null, types: false })
const SCSS = rules({ line: ['//'], spans: [C_BLOCK], slashAfterColon: true, words: null, types: false })
const MARKUP = rules({
  spans: [{ open: '<!--', close: '-->', kind: 'comment', escape: '' }],
  quotes: '"',
  words: null,
  types: false
})
const JSON_RULES = rules({ quotes: '"', words: LITERALS, types: false })
const JSONC = rules({ line: ['//'], spans: [C_BLOCK], words: LITERALS, types: false })
const SQL = rules({ line: ['--'], spans: [C_BLOCK], escape: '', words: SQL_WORDS, foldCase: true, types: false })
const LUA = rules({ line: ['--'], spans: [{ open: '--[[', close: ']]', kind: 'comment', escape: '' }] })
const HASKELL = rules({ line: ['--'], spans: [{ open: '{-', close: '-}', kind: 'comment', escape: '' }], charLiteral: true })

const FAMILIES: ReadonlyArray<readonly [string, Rules]> = [
  ['text txt plain plaintext markdown md diff patch log output console', PLAIN],
  ['js javascript jsx mjs cjs ts typescript tsx mts cts dart groovy', SCRIPT],
  ['java rust rs swift kotlin kt scala zig proto glsl', C_LIKE],
  ['c h cpp c++ cc cxx hpp csharp cs c# objc objective-c', C_DIRECTIVES],
  ['go golang', GO],
  ['php', PHP],
  ['py python python3 pyi', PYTHON],
  ['sh bash zsh shell fish ruby rb perl pl r elixir ex exs dockerfile docker makefile make nginx tcl', HASH],
  ['yaml yml toml ini conf properties env gitignore', HASH_DATA],
  ['powershell pwsh ps1 ps', POWERSHELL],
  ['css', CSS],
  ['scss less sass', SCSS],
  ['html htm xml svg vue xhtml markup', MARKUP],
  ['json', JSON_RULES],
  ['jsonc json5', JSONC],
  ['sql mysql postgres postgresql pgsql sqlite plsql', SQL],
  ['lua', LUA],
  ['hs haskell', HASKELL]
]

const BY_NAME = new Map<string, Rules>()
for (const [names, family] of FAMILIES) for (const name of names.split(' ')) BY_NAME.set(name, family)

function rulesFor(language: string): Rules {
  const name = language.trim().toLowerCase()
  if (name === '') return PLAIN
  return BY_NAME.get(name) ?? GENERIC
}

/**
 * A line longer than this is one plain token: nobody reads minified code by
 * its colours, and thousands of spans on one line are what freezes a window.
 * The state passes through it unchanged.
 */
const MAX_LINE = 5000

const NUMBER = /0[xXbBoO][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][-+]?[0-9]+)?/y
const WORD = /[A-Za-z0-9_$]+/y
const CHAR_LITERAL = /'(?:\\[^']{1,10}|[^'\\])'/y
const DIRECTIVE = /#[ \t]*[A-Za-z]+/y
const CAPITALISED = /^[A-Z][A-Za-z0-9_]*$/
const WORD_CHAR = /[A-Za-z0-9_$]/
const PUNCT = '{}()[].,;:=+-*/%<>!&|^~?'

/** Where `close` starts at or after `from`, minding the escape character; -1 — not on this line. */
function findClose(line: string, from: number, close: string, escape: string): number {
  if (escape === '') return line.indexOf(close, from)
  for (let at = from; at < line.length; at++) {
    if (line[at] === escape) at++
    else if (line.startsWith(close, at)) return at
  }
  return -1
}

/** One line, given what it begins inside; says what the next one begins inside. */
export function highlightLine(
  line: string,
  language = '',
  state: HighlightState = HIGHLIGHT_START
): { tokens: Token[]; state: HighlightState } {
  return scan(line, rulesFor(language), state)
}

function scan(line: string, r: Rules, entering: HighlightState): { tokens: Token[]; state: HighlightState } {
  if (line.length > MAX_LINE) return { tokens: [{ kind: 'plain', text: line }], state: entering }

  const tokens: Token[] = []
  let state = entering
  let i = 0
  /** Where the plain text being gathered began; -1 — none. */
  let plainFrom = -1

  const push = (kind: TokenKind, end: number): void => {
    if (plainFrom !== -1) {
      tokens.push({ kind: 'plain', text: line.slice(plainFrom, i) })
      plainFrom = -1
    }
    tokens.push({ kind, text: line.slice(i, end) })
    i = end
  }
  const plain = (end: number): void => {
    if (plainFrom === -1) plainFrom = i
    i = end
  }
  /** The rest of a span from `from`: to its close, or — still open — to the line's end. */
  const span = (at: number, from: number): void => {
    const s = r.spans[at]!
    const close = findClose(line, from, s.close, s.escape)
    if (close === -1) {
      state = at + 1
      push(s.kind, line.length)
    } else {
      state = HIGHLIGHT_START
      push(s.kind, close + s.close.length)
    }
  }

  if (state !== HIGHLIGHT_START && r.spans[state - 1]) {
    if (line.length === 0) return { tokens, state }
    span(state - 1, 0)
  } else {
    state = HIGHLIGHT_START
  }

  scanning: while (i < line.length) {
    const char = line[i]!

    if (r.starts.includes(char)) {
      for (let at = 0; at < r.spans.length; at++) {
        const open = r.spans[at]!.open
        if (line.startsWith(open, i)) {
          span(at, i + open.length)
          continue scanning
        }
      }

      if (char === '#' && r.directive) {
        DIRECTIVE.lastIndex = i
        if (line.slice(0, i).trim() === '' && DIRECTIVE.test(line)) push('keyword', DIRECTIVE.lastIndex)
        else plain(i + 1)
        continue
      }

      for (const marker of r.line) {
        if (!line.startsWith(marker, i)) continue
        const before = i > 0 ? line[i - 1]! : ' '
        // `$#`, `a#b`, `${#list}`: a hash comment begins a line or follows a space.
        if (marker === '#' && before !== ' ' && before !== '\t') continue
        if (marker === '//' && r.slashAfterColon && before === ':') continue
        push('comment', line.length)
        break scanning
      }

      if (r.quotes.includes(char)) {
        if (char === "'" && r.charLiteral) {
          CHAR_LITERAL.lastIndex = i
          if (CHAR_LITERAL.test(line)) push('string', CHAR_LITERAL.lastIndex)
          else plain(i + 1)
          continue
        }
        const close = findClose(line, i + 1, char, r.escape)
        if (close !== -1) push('string', close + 1)
        else if (char === '"' && r.openDouble) push('string', line.length)
        // An apostrophe with no pair is an apostrophe.
        else plain(i + 1)
        continue
      }
    }

    if (char >= '0' && char <= '9' && !(i > 0 && WORD_CHAR.test(line[i - 1]!))) {
      NUMBER.lastIndex = i
      if (NUMBER.test(line)) {
        push('number', NUMBER.lastIndex)
        continue
      }
    }

    if (WORD_CHAR.test(char)) {
      WORD.lastIndex = i
      WORD.test(line)
      const end = WORD.lastIndex
      const word = line.slice(i, end)
      if (r.words?.has(r.foldCase ? word.toLowerCase() : word)) push('keyword', end)
      else if (r.types && (TYPES.has(word) || CAPITALISED.test(word))) push('type', end)
      else plain(end)
      continue
    }

    if (r.punct && PUNCT.includes(char)) {
      push('punct', i + 1)
      continue
    }

    plain(i + 1)
  }

  if (plainFrom !== -1) tokens.push({ kind: 'plain', text: line.slice(plainFrom) })
  return { tokens, state }
}

// ------------------------------------------------------------------ memo

interface Run {
  rules: Rules
  lines: string[]
  tokens: Token[][]
  /** The state each line ends in. */
  states: HighlightState[]
}

/**
 * The last few texts highlighted. A block being streamed is highlighted again
 * on every delta, and all of it but the tail is what it was: the lines that
 * still begin the text keep their tokens, only the rest is scanned.
 */
const RECENT: Run[] = []
const RECENT_MAX = 4
/** A text longer than this (a file in the viewer) is not kept: it is highlighted once. */
const KEPT_LINES_MAX = 3000

/** One array of tokens per line, so the renderer can keep line structure. */
export function highlight(code: string, language = ''): Token[][] {
  const r = rulesFor(language)
  const lines = code.split('\n')

  let best: Run | null = null
  let shared = 0
  if (lines.length > 1) {
    for (const run of RECENT) {
      if (run.rules !== r) continue
      const max = Math.min(run.lines.length, lines.length)
      let same = 0
      while (same < max && run.lines[same] === lines[same]) same++
      if (same > shared) {
        best = run
        shared = same
      }
    }
  }

  const tokens: Token[][] = best ? best.tokens.slice(0, shared) : []
  const states: HighlightState[] = best ? best.states.slice(0, shared) : []
  let state = shared > 0 ? states[shared - 1]! : HIGHLIGHT_START
  for (let at = shared; at < lines.length; at++) {
    const scanned = scan(lines[at]!, r, state)
    tokens.push(scanned.tokens)
    state = scanned.state
    states.push(state)
  }

  if (lines.length > 1 && lines.length <= KEPT_LINES_MAX) {
    // The text this one grew out of is replaced by it; otherwise the oldest goes.
    const at = best && shared >= best.lines.length - 1 ? RECENT.indexOf(best) : -1
    if (at !== -1) RECENT.splice(at, 1)
    else if (RECENT.length >= RECENT_MAX) RECENT.shift()
    RECENT.push({ rules: r, lines, tokens, states })
  }
  return tokens
}
