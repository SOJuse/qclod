/**
 * The markdown the agent already writes, turned into something we can render.
 *
 * Claude formats its answers in markdown whether or not anyone asks it to —
 * headings, lists, fenced code, tables. Showing that as raw text is why the
 * ribbon reads as a wall of asterisks and backticks.
 *
 * Written here rather than pulled from a library for one reason that matters:
 * this produces a tree of plain data, which React renders as elements. No HTML
 * string ever exists, so no `dangerouslySetInnerHTML`, so nothing the agent
 * writes — or that a web page it read told it to write — can become markup.
 *
 * It follows CommonMark and GFM where a model's output meets them: fences,
 * flanking rules of emphasis, code spans, lists with blocks inside their
 * items, pipe tables, autolinks. Left out: setext headings (a model's «---»
 * is a rule), indented code, reference links; raw HTML is always text.
 */

export type Span =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; spans: Span[] }
  | { kind: 'em'; spans: Span[] }
  | { kind: 'strike'; spans: Span[] }
  | { kind: 'link'; href: string; spans: Span[] }
  | { kind: 'image'; src: string; alt: string }
  /** `<br>`: the one tag a model writes for want of a markdown way, in table cells. */
  | { kind: 'break' }

export interface ListItem {
  /** The item's first paragraph. */
  spans: Span[]
  /** What else lies under the item: nested lists, more paragraphs, code. */
  children: Block[]
  /** `- [x]` renders as a checkbox rather than a bullet. */
  checked?: boolean
}

export type Align = 'left' | 'center' | 'right' | null

export type Block =
  | { kind: 'paragraph'; spans: Span[] }
  | { kind: 'heading'; level: number; spans: Span[] }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'rule' }
  | { kind: 'table'; head: Span[][]; rows: Span[][][]; align: Align[] }

export interface ParseOptions {
  /**
   * The text is still being written: a `**` or a backtick left open at its
   * very end is read as closed there, so the markers do not flash as text.
   */
  streaming?: boolean
}

const FENCE = /^(\s*)(`{3,}|~{3,})[ \t]*(.*)$/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/
const QUOTE = /^\s*>\s?(.*)$/
const TASK = /^\[([ xX])\]\s+(.*)$/
const DIVIDER_CELL = /^:?-+:?$/

function isBlank(line: string): boolean {
  return line.trim() === ''
}

function indentOf(line: string): number {
  const match = /^\s*/.exec(line)
  return match ? match[0].replace(/\t/g, '    ').length : 0
}

/** The line without its first `columns` columns of indentation (a tab is four). */
function outdent(line: string, columns: number): string {
  let at = 0
  let left = columns
  while (left > 0 && at < line.length) {
    const char = line[at]
    if (char === ' ') left -= 1
    else if (char === '\t') left -= 4
    else break
    at++
  }
  return line.slice(at)
}

interface Fence {
  char: string
  length: number
  indent: number
  language: string
}

/** An opening fence; a backtick one cannot carry a backtick in its info string. */
function openFence(line: string): Fence | null {
  const match = FENCE.exec(line)
  if (!match) return null
  const marker = match[2]!
  const info = match[3]!.trim()
  if (marker[0] === '`' && info.includes('`')) return null
  return { char: marker[0]!, length: marker.length, indent: indentOf(line), language: info.split(/\s+/)[0] ?? '' }
}

/** The closing fence: the same character, at least as long, and nothing after it. */
function closesFence(line: string, fence: Fence): boolean {
  const text = line.trim()
  if (text.length < fence.length) return false
  for (let i = 0; i < text.length; i++) if (text[i] !== fence.char) return false
  return true
}

/** Cells of a table row; `\|` is a pipe inside a cell, not a border. */
function splitRow(line: string): string[] {
  const text = line.trim()
  const cells: string[] = []
  let cell = ''
  let i = text.startsWith('|') ? 1 : 0
  for (; i < text.length; i++) {
    const char = text[i]!
    if (char === '\\' && text[i + 1] === '|') {
      cell += '|'
      i++
    } else if (char === '|') {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += char
    }
  }
  // What follows the last border: a cell, unless the row was closed by it.
  if (cell.trim() !== '' || !text.endsWith('|') || text === '|') cells.push(cell.trim())
  return cells
}

/** The alignments a divider row sets, or null when the line is not one. */
function dividerOf(line: string): Align[] | null {
  if (!line.includes('|') || !line.includes('-')) return null
  const cells = splitRow(line)
  const out: Align[] = []
  for (const cell of cells) {
    if (!DIVIDER_CELL.test(cell)) return null
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    out.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null)
  }
  return out.length > 0 ? out : null
}

/** A table needs its divider row, with as many columns as the head, to be a table at all. */
function tableAt(lines: string[], i: number): { head: string[]; align: Align[] } | null {
  const line = lines[i]!
  const next = lines[i + 1]
  if (next === undefined || !line.includes('|')) return null
  const align = dividerOf(next)
  if (!align) return null
  const head = splitRow(line)
  return head.length === align.length ? { head, align } : null
}

interface Marker {
  indent: number
  ordered: boolean
  start: number
  /** The column the item's own text starts at: what its further lines are indented to. */
  contentIndent: number
  content: string
}

function markerOf(line: string): Marker | null {
  const match = ITEM.exec(line)
  if (!match || RULE.test(line)) return null
  const indent = indentOf(line)
  const sign = match[2]!
  const gap = match[3] ?? ''
  const content = match[4] ?? ''
  const ordered = sign.length > 1 || /\d/.test(sign)
  // Five spaces and more after the sign would be indented code: the text then starts one in.
  const spaces = content === '' || gap.includes('\t') || gap.length > 4 ? 1 : gap.length
  return {
    indent,
    ordered,
    start: ordered ? Number(sign.slice(0, -1)) : 1,
    contentIndent: indent + sign.length + spaces,
    content
  }
}

/** A line that ends a paragraph by starting a block of its own. */
function interrupts(lines: string[], i: number): boolean {
  const line = lines[i]!
  if (openFence(line) || HEADING.test(line) || QUOTE.test(line) || RULE.test(line)) return true
  const marker = markerOf(line)
  // Only a list that starts at one, with something in its first item, breaks
  // into a paragraph: «2019. Потом» on a wrapped line is not a list.
  if (marker && marker.content !== '' && (!marker.ordered || marker.start === 1)) return true
  return tableAt(lines, i) !== null
}

/** Markdown is line-based above the sentence, so the block pass is too. */
export function parseMarkdown(source: string, options: ParseOptions = {}): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  // Trailing blank lines are not «the end» of anything still being written.
  while (lines.length > 0 && isBlank(lines[lines.length - 1]!)) lines.pop()
  return parseBlocks(lines, options.streaming === true)
}

/** `tail`: these lines end a text still being written (see ParseOptions). */
function parseBlocks(lines: string[], tail: boolean): Block[] {
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!

    if (isBlank(line)) {
      i++
      continue
    }

    const fence = openFence(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !closesFence(lines[i]!, fence)) {
        body.push(outdent(lines[i]!, fence.indent))
        i++
      }
      // An unterminated fence still renders as code: the agent is mid-stream.
      if (i < lines.length) i++
      blocks.push({ kind: 'code', language: fence.language, code: body.join('\n') })
      continue
    }

    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' })
      i++
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      i++
      blocks.push({
        kind: 'heading',
        level: heading[1]!.length,
        spans: parseInline((heading[2] ?? '').replace(/(^|\s+)#+\s*$/, '').trim(), tail && i >= lines.length)
      })
      continue
    }

    if (QUOTE.test(line)) {
      const body: string[] = []
      while (i < lines.length && QUOTE.test(lines[i]!)) {
        body.push(QUOTE.exec(lines[i]!)![1]!)
        i++
      }
      blocks.push({ kind: 'quote', blocks: parseBlocks(body, tail && i >= lines.length) })
      continue
    }

    const table = tableAt(lines, i)
    if (table) {
      const width = table.head.length
      i += 2
      const rows: Span[][][] = []
      while (i < lines.length && lines[i]!.includes('|') && !isBlank(lines[i]!)) {
        // A row is as wide as the head: short ones are padded, long ones cut.
        const cells = splitRow(lines[i]!).slice(0, width)
        while (cells.length < width) cells.push('')
        rows.push(cells.map((cell) => parseInline(cell)))
        i++
      }
      blocks.push({ kind: 'table', head: table.head.map((cell) => parseInline(cell)), rows, align: table.align })
      continue
    }

    if (markerOf(line)) {
      const [list, next] = parseList(lines, i, tail)
      blocks.push(list)
      i = next
      continue
    }

    // Everything else is a paragraph, running until a blank line or a line
    // that starts a block of its own.
    const paragraph: string[] = [line.trim()]
    i++
    while (i < lines.length && !isBlank(lines[i]!) && !interrupts(lines, i)) {
      paragraph.push(lines[i]!.trim())
      i++
    }
    blocks.push({ kind: 'paragraph', spans: parseInline(paragraph.join('\n'), tail && i >= lines.length) })
  }

  return blocks
}

/**
 * Reads one list. An item owns the lines indented to its text — more
 * paragraphs, fenced code, nested lists — and, more leniently than
 * CommonMark, any list marker indented deeper than its own: models nest
 * under «1.» with two spaces.
 */
function parseList(lines: string[], start: number, tail: boolean): [Block, number] {
  const first = markerOf(lines[start]!)!
  const items: ListItem[] = []
  let i = start

  while (i < lines.length) {
    if (isBlank(lines[i]!)) {
      // Blank lines between items do not end the list; anything else after them does.
      let next = i
      while (next < lines.length && isBlank(lines[next]!)) next++
      const sibling = next < lines.length ? markerOf(lines[next]!) : null
      if (!sibling || sibling.indent < first.indent || sibling.ordered !== first.ordered) break
      i = next
      continue
    }

    const marker = markerOf(lines[i]!)
    if (!marker || marker.indent < first.indent || marker.ordered !== first.ordered) break

    const body: string[] = [marker.content]
    let fence = openFence(marker.content)
    /** Whether the line before can be carried on by an unindented one. */
    let prose = !fence && marker.content !== '' && !HEADING.test(marker.content)
    i++

    while (i < lines.length) {
      const line = lines[i]!
      if (isBlank(line)) {
        let next = i
        while (next < lines.length && isBlank(lines[next]!)) next++
        if (next >= lines.length) break
        const indent = indentOf(lines[next]!)
        const deeper = markerOf(lines[next]!)
        if (indent < marker.contentIndent && !(deeper && deeper.indent > marker.indent)) break
        for (; i < next; i++) body.push('')
        prose = false
        continue
      }

      const indent = indentOf(line)
      let mine: string | null = null
      if (indent >= marker.contentIndent) {
        mine = outdent(line, marker.contentIndent)
      } else if (!fence) {
        const deeper = markerOf(line)
        if (deeper) {
          if (deeper.indent > marker.indent) mine = outdent(line, indent)
        } else if (prose && !interrupts(lines, i)) {
          // A lazy continuation: the paragraph goes on without its indentation.
          mine = line.trim()
        }
      }
      if (mine === null) break

      if (fence) {
        if (closesFence(mine, fence)) fence = null
        prose = false
      } else {
        fence = openFence(mine)
        prose = !fence && !HEADING.test(mine) && !RULE.test(mine)
      }
      body.push(mine)
      i++
    }

    const task = TASK.exec(body[0]!)
    if (task) body[0] = task[2]!
    const blocks = parseBlocks(body, tail && i >= lines.length)
    const lead = blocks[0]
    items.push({
      spans: lead?.kind === 'paragraph' ? lead.spans : [],
      children: lead?.kind === 'paragraph' ? blocks.slice(1) : blocks,
      ...(task ? { checked: task[1]!.toLowerCase() === 'x' } : {})
    })
  }

  return [{ kind: 'list', ordered: first.ordered, start: first.start, items }, i]
}

// ------------------------------------------------------------------ inline

/** A run of `*`, `_` or `~` that may open or close emphasis; what is left of it is text. */
interface Delimiter {
  kind: 'delimiter'
  char: string
  count: number
  /** The run's length as written: the rule of three is about it. */
  length: number
  canOpen: boolean
  canClose: boolean
}

type Node = Span | Delimiter

/**
 * `[words](address)`; an address with spaces goes in `<…>`, as CommonMark has
 * it. The words may hold one level of brackets, the address one of parentheses.
 */
const LINK =
  /\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(\s*(<[^>\n]+>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y
/** `<https://…>`: an address written as one. */
const ANGLE_URL = /<(https?:\/\/[^\s<>]+)>/y
const BREAK_TAG = /<br\s*\/?>/iy
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>`]+/iy
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,9}));/y
/** Text that is nothing but itself, up to the next character that may mean something. */
const PLAIN = /[^`\\![\]<&hHwW*_~]+/y
const WORD = /[\p{L}\p{N}]/u
const PUNCTUATION = /[\p{P}\p{S}]/u
/** What CommonMark lets a backslash escape: ASCII punctuation, nothing else. */
const ESCAPABLE = /[!-/:-@[-`{-~]/
/** The start of a path from a drive or a share, after what may open it. */
const PATH_ROOT = /["'(\[{«„“]*(?:[A-Za-z]:[\\/]|\\\\(?=[\p{L}\p{N}_$.-]))/uy
/** How far back a backslash looks for the start of its word. */
const PATH_LOOKBACK = 300

/** The entities a model does write; anything else stays as written. */
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  rarr: '→',
  larr: '←',
  le: '≤',
  ge: '≥',
  ne: '≠',
  deg: '°'
}

/** The address as written, without the `<…>` that let it hold spaces. */
function address(raw: string): string {
  return raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char)
}

/**
 * A backslash inside a Windows path is a separator, whatever follows it:
 * `C:\Users\x\.claude\_tmp` loses nothing. So is one between a name and a
 * dot-name (`src\.config`). CommonMark would read `\.` and `\_` as escapes.
 */
function isPathSeparator(source: string, at: number): boolean {
  if (WORD.test(source[at - 1] ?? '') && source[at + 1] === '.' && WORD.test(source[at + 2] ?? '')) return true
  let start = at
  const floor = Math.max(0, at - PATH_LOOKBACK)
  while (start > floor && !/\s/.test(source[start - 1]!)) start--
  PATH_ROOT.lastIndex = start
  const root = PATH_ROOT.exec(source)
  // The root's own separators count too: the one of «C:\» and both of «\\share».
  return root !== null && start + root[0].length <= at + 2
}

/**
 * Where a bare address ends: not at the sentence's own punctuation, and not
 * at a closing parenthesis that the address did not open (GFM).
 */
function trimUrl(raw: string): string {
  let end = raw.length
  for (;;) {
    const last = raw[end - 1]
    if (last === undefined) break
    if (/[?!.,:;*_~'"»”’…]/.test(last)) {
      end--
      continue
    }
    if (last === ')') {
      let depth = 0
      for (let i = 0; i < end; i++) {
        if (raw[i] === '(') depth++
        else if (raw[i] === ')') depth--
      }
      if (depth < 0) {
        end--
        continue
      }
    }
    break
  }
  return raw.slice(0, end)
}

/** One leading and one trailing space go, when both are there and the code is not all spaces. */
function codeText(raw: string): string {
  const text = raw.replace(/\n/g, ' ')
  return text.length > 1 && text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '' ? text.slice(1, -1) : text
}

/**
 * Spans inside a line. Code wins over everything else — inside backticks the
 * asterisks are asterisks, which is exactly why the agent put them there.
 *
 * `tail`: the source ends a text still being written (see ParseOptions).
 */
export function parseInline(source: string, tail = false): Span[] {
  const nodes: Node[] = []
  const length = source.length
  let text = ''
  let i = 0
  /** Backtick runs of these lengths have no closer further on: not looked for twice. */
  const unclosed = new Set<number>()

  const flush = (): void => {
    if (text !== '') {
      nodes.push({ kind: 'text', text })
      text = ''
    }
  }
  const push = (node: Node): void => {
    flush()
    nodes.push(node)
  }
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = i
    return pattern.exec(source)
  }

  while (i < length) {
    const plain = match(PLAIN)
    if (plain) {
      text += plain[0]
      i += plain[0].length
      continue
    }
    const char = source[i]!

    if (char === '`') {
      let run = 1
      while (source[i + run] === '`') run++
      let close = -1
      if (!unclosed.has(run)) {
        // Only a run of the same length closes it.
        let at = i + run
        while (at < length) {
          const tick = source.indexOf('`', at)
          if (tick === -1) break
          let end = tick
          while (source[end] === '`') end++
          if (end - tick === run) {
            close = tick
            break
          }
          at = end
        }
        if (close === -1) unclosed.add(run)
      }
      if (close !== -1) {
        push({ kind: 'code', text: codeText(source.slice(i + run, close)) })
        i = close + run
        continue
      }
      if (tail && run < 3) {
        // Still being written: what follows is code already, the marker alone is nothing yet.
        const rest = source.slice(i + run)
        if (rest.trim() !== '') push({ kind: 'code', text: rest })
        i = length
        continue
      }
      text += source.slice(i, i + run)
      i += run
      continue
    }

    if (char === '\\') {
      const next = source[i + 1]
      if (next !== undefined && ESCAPABLE.test(next) && !isPathSeparator(source, i)) {
        text += next
        i += 2
      } else {
        text += char
        i++
      }
      continue
    }

    if (char === '!' && source[i + 1] === '[') {
      LINK.lastIndex = i + 1
      const image = LINK.exec(source)
      if (image) {
        push({ kind: 'image', src: address(image[2]!), alt: image[1]! })
        i += 1 + image[0].length
        continue
      }
    }

    if (char === '[') {
      const link = match(LINK)
      if (link) {
        push({ kind: 'link', href: address(link[2]!), spans: parseInline(link[1]!) })
        i += link[0].length
        continue
      }
    }

    if (char === '<') {
      const url = match(ANGLE_URL)
      if (url) {
        push({ kind: 'link', href: url[1]!, spans: [{ kind: 'text', text: url[1]! }] })
        i += url[0].length
        continue
      }
      const br = match(BREAK_TAG)
      if (br) {
        push({ kind: 'break' })
        i += br[0].length
        continue
      }
    }

    if (char === '&') {
      const entity = match(ENTITY)
      if (entity) {
        const code = entity[1] ? Number(entity[1]) : entity[2] ? parseInt(entity[2], 16) : -1
        const named = entity[3] !== undefined && Object.hasOwn(ENTITIES, entity[3]) ? ENTITIES[entity[3]] : undefined
        const decoded = named ?? (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined)
        if (decoded !== undefined) {
          text += decoded
          i += entity[0].length
          continue
        }
      }
    }

    if ((char === 'h' || char === 'H' || char === 'w' || char === 'W') && !WORD.test(source[i - 1] ?? '')) {
      const found = match(BARE_URL)
      const url = found ? trimUrl(found[0]) : ''
      const www = /^www\./i.test(url)
      // «www.» alone is no address: it needs a host with a dot in it.
      if (www ? /^www\.[^\s./]+\.[^\s./]/i.test(url) : /^https?:\/\/[^\s/]/i.test(url)) {
        push({ kind: 'link', href: www ? `http://${url}` : url, spans: [{ kind: 'text', text: url }] })
        i += url.length
        continue
      }
    }

    if (char === '*' || char === '_' || char === '~') {
      let run = 1
      while (source[i + run] === char) run++
      const before = source[i - 1]
      const after = source[i + run]
      const beforePunct = before !== undefined && PUNCTUATION.test(before)
      const afterPunct = after !== undefined && PUNCTUATION.test(after)
      const left = !isSpace(after) && (!afterPunct || isSpace(before) || beforePunct)
      const right = !isSpace(before) && (!beforePunct || isSpace(after) || afterPunct)
      // «_» inside a word is the word's own: snake_case_name.
      const canOpen = char === '_' ? left && (!right || beforePunct) : left
      const canClose = char === '_' ? right && (!left || afterPunct) : right
      // Still being written: a marker with nothing after it yet is not shown.
      if (tail && run >= 2 && i + run === length && !canClose) {
        i += run
        continue
      }
      if ((canOpen || canClose) && (char !== '~' || run === 2)) {
        push({ kind: 'delimiter', char, count: run, length: run, canOpen, canClose })
      } else {
        text += source.slice(i, i + run)
      }
      i += run
      continue
    }

    text += char
    i++
  }

  flush()
  return resolveEmphasis(nodes, tail)
}

function wrap(char: string, strong: boolean, spans: Span[]): Span {
  if (char === '~') return { kind: 'strike', spans }
  return strong ? { kind: 'strong', spans } : { kind: 'em', spans }
}

/** What is left of the delimiters is the characters they were; neighbours of text become one text. */
function settle(nodes: Node[]): Span[] {
  const out: Span[] = []
  for (const node of nodes) {
    const span: Span | null =
      node.kind !== 'delimiter' ? node : node.count > 0 ? { kind: 'text', text: node.char.repeat(node.count) } : null
    if (!span) continue
    const last = out[out.length - 1]
    if (span.kind === 'text' && last?.kind === 'text') out[out.length - 1] = { kind: 'text', text: last.text + span.text }
    else out.push(span)
  }
  return out
}

/**
 * Pairs the delimiter runs the way CommonMark does («process emphasis»): each
 * closer takes the nearest opener of its character, two characters make
 * strong and one emphasis, and what a pair encloses is settled before the
 * pair itself — so `*a **b** c*` nests instead of crossing.
 */
function resolveEmphasis(nodes: Node[], tail: boolean): Span[] {
  /** Below this index there is no opener of the character: a closer does not look there again. */
  const bottom: Record<string, number> = { '*': 0, _: 0, '~': 0 }
  let at = 0

  while (at < nodes.length) {
    const closer = nodes[at]!
    if (closer.kind !== 'delimiter' || !closer.canClose || closer.count === 0) {
      at++
      continue
    }

    let openerAt = -1
    let skipped = false
    for (let j = at - 1; j >= bottom[closer.char]!; j--) {
      const opener = nodes[j]!
      if (opener.kind !== 'delimiter' || opener.char !== closer.char || !opener.canOpen || opener.count === 0) continue
      // The rule of three: a run that both opens and closes does not pair
      // with one whose length makes their sum a multiple of three.
      const odd =
        (closer.canOpen || opener.canClose) &&
        (opener.length + closer.length) % 3 === 0 &&
        !(opener.length % 3 === 0 && closer.length % 3 === 0)
      if (odd || (closer.char === '~' && (opener.count !== 2 || closer.count !== 2))) {
        skipped = true
        continue
      }
      openerAt = j
      break
    }

    if (openerAt === -1) {
      if (!skipped) bottom[closer.char] = at
      // It may still open something further on; as a closer it is spent.
      if (!closer.canOpen) closer.canClose = false
      at++
      continue
    }

    const opener = nodes[openerAt] as Delimiter
    const strong = closer.char === '~' || (opener.count >= 2 && closer.count >= 2)
    const used = strong ? 2 : 1
    opener.count -= used
    closer.count -= used
    const inner = settle(nodes.splice(openerAt + 1, at - openerAt - 1))
    nodes.splice(openerAt + 1, 0, wrap(closer.char, strong, inner))
    at = openerAt + 2
    for (const char of Object.keys(bottom)) bottom[char] = Math.min(bottom[char]!, openerAt + 1)
    if (opener.count === 0) {
      nodes.splice(openerAt, 1)
      at--
    }
    if (closer.count === 0) nodes.splice(at, 1)
  }

  if (tail) closeTail(nodes)
  return settle(nodes)
}

/**
 * Still being written: a `**` or `~~` opened and not yet closed takes what
 * follows it; one with nothing after it yet is not shown. A single `*` or `_`
 * is left alone — «*.ts» is too often not emphasis to guess at.
 */
function closeTail(nodes: Node[]): void {
  for (let j = nodes.length - 1; j >= 0; j--) {
    const node = nodes[j]!
    if (node.kind !== 'delimiter' || !node.canOpen || node.count < 2) continue
    const inner = settle(nodes.splice(j + 1))
    const strong = wrap(node.char, true, inner)
    // «***»: strong inside emphasis, as it will be once closed.
    const span = node.count >= 3 && node.char !== '~' ? wrap(node.char, false, [strong]) : strong
    nodes.splice(j, 1, ...(inner.length > 0 ? [span] : []))
  }
}
