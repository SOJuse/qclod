import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { bytes, lines, plural, seconds } from '../../../shared/format'
import { found, mediaOutcome, type DiffHunk, type ToolCardItem, type ToolView } from '../../../shared/toolView'
import { CopyButton } from '../CopyButton'
import { pathTexts } from '../../paths/linkify'
import { LinkedText, PathLink } from '../../paths/PathLink'
import { useResolvedPaths } from '../../paths/useResolvedPaths'
import { ArtifactBody } from './ArtifactBody'
import { DiffView } from './DiffView'
import { outputText } from './outputText'
import { RawJson } from './RawJson'

/** The tab whose folder the card's paths are relative to. */
const Tab = createContext('')

/**
 * What an opened tool card shows, by the kind of call: the facts of the call
 * as label and value, then its output in a bounded block. The raw input and
 * output sit folded at the bottom of every card.
 */
export function ToolBody({
  item,
  view,
  cwd,
  tabId
}: {
  item: ToolCardItem
  view: ToolView
  cwd: string
  tabId: string
}): JSX.Element {
  // A failure that came with no words still says it failed.
  const error = item.kind === 'toolError' ? outputText(item.error).trim() || NO_REASON : ''
  return (
    <Tab.Provider value={tabId}>
      <div className="tool-body" data-testid="tool-detail">
        {error && (
          <pre className="tool-pre tool-error" data-testid="tool-error">
            {error}
          </pre>
        )}
        <ViewBody item={item} view={view} cwd={cwd} />
        <RawJson item={item} />
      </div>
    </Tab.Provider>
  )
}

const NO_REASON = 'Инструмент не сообщил причину.'

/** A whole path, as a link when it exists. */
function PathText({ path }: { path: string }): JSX.Element {
  const tabId = useContext(Tab)
  const raws = useMemo(() => (path ? [path] : []), [path])
  const target = useResolvedPaths(tabId, raws).get(path)
  return target ? (
    <PathLink tabId={tabId} target={target}>
      {path}
    </PathLink>
  ) : (
    <>{path}</>
  )
}

/** Output text with the paths in it as links. */
function OutputText({ text }: { text: string }): JSX.Element {
  const tabId = useContext(Tab)
  const raws = useMemo(() => pathTexts(text), [text])
  const resolved = useResolvedPaths(tabId, raws)
  return <LinkedText tabId={tabId} text={text} resolved={resolved} />
}

function ViewBody({ item, view, cwd }: { item: ToolCardItem; view: ToolView; cwd: string }): JSX.Element | null {
  const failed = item.kind === 'toolError'

  switch (view.type) {
    case 'command':
      return (
        <>
          <Facts>
            <Fact label="Команда">
              <code className="tool-mono tool-wrap">{view.command}</code>
            </Fact>
            {view.description && <Fact label="Зачем">{view.description}</Fact>}
            {cwd && (
              <Fact label="Папка">
                <span className="tool-mono" data-testid="tool-cwd">
                  {cwd}
                </span>
              </Fact>
            )}
            {view.note && <Fact label="Итог">{view.note}</Fact>}
            {view.interrupted && <Fact label="Итог">прервано</Fact>}
            {view.backgroundTaskId && <Fact label="В фоне">задача {view.backgroundTaskId}</Fact>}
            <Duration item={item} />
          </Facts>
          {view.stdout && <Output label="Вывод" testId="tool-stdout" text={view.stdout} />}
          {view.stderr && <Output label="Ошибки" testId="tool-stderr" text={view.stderr} />}
        </>
      )

    case 'edit':
      return (
        <>
          <Facts>
            <PathFact path={view.path} />
            {view.note && <Fact label="Что">{view.note}</Fact>}
            <Fact label="Строки">{changed(view.added, view.removed)}</Fact>
          </Facts>
          {view.hunks.some((h) => h.lines.length > 0) && (
            <Diff
              hunks={view.hunks}
              path={view.path}
              numbers={view.exact}
              {...(view.language !== undefined ? { language: view.language } : {})}
            />
          )}
        </>
      )

    case 'write': {
      const more = view.totalLines - view.head.length
      return (
        <>
          <Facts>
            <PathFact path={view.path} />
            <Fact label="Файл">{view.created ? 'новый' : 'перезаписан'}</Fact>
            <Fact label="Размер">
              {bytes(view.size)}, {lines(view.totalLines)}
            </Fact>
          </Facts>
          {view.head.length > 0 && (
            <Numbered
              label={more > 0 ? `Первые ${view.head.length} ${plural(view.head.length, 'строка', 'строки', 'строк')}` : 'Содержимое'}
              start={1}
              rows={view.head}
            />
          )}
          {more > 0 && <p className="tool-more">и ещё {lines(more)}</p>}
        </>
      )
    }

    case 'read': {
      const last = view.startLine + view.numLines - 1
      const more = view.numLines - view.preview.length
      return (
        <>
          <Facts>
            <PathFact path={view.path} />
            {view.media ? (
              <Fact label="Содержимое">
                <span data-testid="tool-media">
                  {mediaOutcome(view.media)}
                  {view.media.width !== undefined && view.media.height !== undefined
                    ? ` · ${view.media.width}×${view.media.height}`
                    : ''}
                </span>
              </Fact>
            ) : (
              <Fact label="Строки">
                {view.numLines === 0
                  ? 'пусто'
                  : view.numLines < view.totalLines
                    ? `${view.startLine}–${last} из ${view.totalLines}`
                    : `все ${view.totalLines}`}
              </Fact>
            )}
          </Facts>
          {view.preview.length > 0 && (
            <Numbered label={more > 0 ? 'Начало' : 'Содержимое'} start={view.startLine} rows={view.preview} />
          )}
          {view.preview.length > 0 && more > 0 && <p className="tool-more">и ещё {lines(more)}</p>}
        </>
      )
    }

    case 'search':
      return (
        <>
          <Facts>
            {view.pattern && (
              <Fact label="Запрос">
                <code className="tool-mono tool-wrap">{view.pattern}</code>
              </Fact>
            )}
            {view.where && (
              <Fact label="Где">
                <span className="tool-mono tool-wrap">{view.where}</span>
              </Fact>
            )}
            <Fact label="Найдено">
              {found(view.count, view.unit)}
              {view.truncated ? ' · список неполный' : ''}
            </Fact>
            <Duration item={item} />
          </Facts>
          <Listed
            className="tool-list tool-mono"
            testId="tool-matches"
            rows={view.files}
            render={(file, i) => (
              <li key={i} className="tool-match" data-testid="tool-match">
                <PathText path={file} />
              </li>
            )}
          />
          {view.content && <Output label={view.unit === 'tools' ? 'Инструменты' : 'Совпадения'} text={view.content} />}
        </>
      )

    case 'web':
      return (
        <>
          <Facts>
            {view.url && (
              <Fact label="Адрес">
                <span className="tool-mono tool-wrap">{view.url}</span>
              </Fact>
            )}
            {view.query && <Fact label="Запрос">{view.query}</Fact>}
            {view.status && <Fact label="Ответ">{view.status}</Fact>}
            <Duration item={item} />
          </Facts>
          <Listed
            className="tool-list"
            testId="tool-results"
            rows={view.results}
            render={(r, i) => (
              <li key={i} className="tool-result">
                <span className="tool-result-title">{r.title || r.url}</span>
                {r.title && <span className="tool-result-url tool-mono">{r.url}</span>}
                {r.snippet && <span className="tool-result-snippet">{r.snippet}</span>}
              </li>
            )}
          />
          {view.text && <Output label={view.url ? 'Что взято со страницы' : 'Ответ'} text={view.text} />}
        </>
      )

    case 'mcp':
      return (
        <>
          <Facts>
            <Fact label="Сервер">{view.server}</Fact>
            <Fact label="Инструмент">
              <span className="tool-mono">{view.tool}</span>
            </Fact>
            <Duration item={item} />
          </Facts>
          <Args args={view.args} />
          {/* A failed call's text is already shown on top as the error. */}
          {!failed && view.result && <Output label="Результат" text={view.result} />}
        </>
      )

    // 1.1.0: the Artifact tool — its address opens in «Просмотр».
    case 'artifact':
      return (
        <>
          <ArtifactBody view={view} />
          {view.text && <Output label="Что взято со страницы" text={view.text} />}
        </>
      )

    default:
      // A tool with no view of its own, an old record or a failed call: what
      // it was asked, then what came back.
      return (
        <>
          <Facts>
            <Duration item={item} />
          </Facts>
          {!view.hideArgs && <Args args={argRows(item.input ?? {}, INPUT_LABEL)} />}
          {!failed && view.text && <Output label={view.label ?? 'Результат'} text={view.text} />}
        </>
      )
  }
}

/**
 * Input fields of the SDK's own tools (sdk-tools.d.ts), in words. A field not
 * listed keeps its own name, set in monospace: it is a name, not a word.
 */
const INPUT_LABEL: Record<string, string> = {
  command: 'Команда',
  description: 'Описание',
  file_path: 'Файл',
  notebook_path: 'Блокнот',
  path: 'Где',
  pattern: 'Шаблон',
  glob: 'Маска',
  url: 'Адрес',
  query: 'Запрос',
  prompt: 'Задание',
  content: 'Содержимое',
  old_string: 'Было',
  new_string: 'Стало',
  replace_all: 'Заменить все',
  offset: 'С строки',
  limit: 'Строк',
  timeout: 'Предел времени',
  run_in_background: 'В фоне',
  subagent_type: 'Тип агента',
  todos: 'Задачи',
  plan: 'План',
  task_id: 'Задача',
  shell_id: 'Оболочка',
  bash_id: 'Оболочка',
  skill: 'Навык',
  args: 'Аргументы',
  edits: 'Правки',
  cell_id: 'Ячейка',
  cell_type: 'Вид ячейки',
  edit_mode: 'Действие',
  new_source: 'Стало',
  timeout_ms: 'Предел времени',
  max_results: 'Не больше',
  output_mode: 'Что выводить',
  to: 'Кому',
  message: 'Сообщение'
}

interface ArgRow {
  key: string
  /** Shown as a word, not as the raw field name. */
  label?: string
  value: string
}

function argRows(input: Record<string, unknown>, labels: Record<string, string> = {}): ArgRow[] {
  return Object.entries(input).map(([key, value]) => {
    const label = labels[key]
    return {
      key,
      ...(label ? { label } : {}),
      value: typeof value === 'string' ? value : (JSON.stringify(value) ?? '')
    }
  })
}

/** The call's arguments as a key–value table. */
function Args({ args }: { args: ArgRow[] }): JSX.Element | null {
  if (args.length === 0) return null
  return (
    <table className="tool-args" data-testid="tool-args">
      <tbody>
        {args.map((arg) => (
          <tr key={arg.key}>
            <th scope="row" className={arg.label ? undefined : 'tool-mono'}>
              {arg.label ?? arg.key}
            </th>
            <td className="tool-mono tool-wrap">{arg.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function changed(added: number, removed: number): string {
  return `добавлено ${added}, удалено ${removed}`
}

/** Label and value pairs, in two aligned columns. */
function Facts({ children }: { children: ReactNode }): JSX.Element | null {
  return <dl className="tool-facts">{children}</dl>
}

function Fact({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

function PathFact({ path }: { path: string }): JSX.Element | null {
  if (!path) return null
  return (
    <Fact label="Файл">
      <span className="tool-mono tool-wrap">
        <PathText path={path} />
      </span>
    </Fact>
  )
}

/** How long the call took, measured by the ribbon; nothing for a call too quick to matter. */
function Duration({ item }: { item: ToolCardItem }): JSX.Element | null {
  const ms = item.durationMs
  if (ms === undefined || ms < 100) return null
  return <Fact label="Время">{seconds(ms)}</Fact>
}

/**
 * A block at most 320px tall with its own scroll (--tool-output-max), the
 * same for every kind of body: output, a diff, the lines of a file.
 * «Показать всё» lifts the limit; it shows what the card kept, the card never
 * asks for more.
 */
function useClamp<T extends HTMLElement>(dep: unknown): {
  box: RefObject<T>
  whole: boolean
  toggle: JSX.Element | null
} {
  const box = useRef<T>(null)
  const [overflows, setOverflows] = useState(false)
  const [whole, setWhole] = useState(false)

  // Re-measured on resize too: a narrower window wraps more and overflows sooner.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = (): void => setOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [dep])

  const toggle =
    overflows || whole ? (
      <button
        type="button"
        className="tool-output-more"
        data-testid="tool-output-more"
        title={whole ? 'Свернуть' : 'Показать целиком'}
        onClick={() => setWhole((w) => !w)}
      >
        {whole ? 'Свернуть' : 'Показать всё'}
      </button>
    ) : null
  return { box, whole, toggle }
}

/** What a command or a tool printed, cleaned of terminal codes; «Скопировать» takes that same text. */
function Output({ label, text, testId }: { label: string; text: string; testId?: string }): JSX.Element {
  const shown = useMemo(() => outputText(text), [text])
  const { box, whole, toggle } = useClamp<HTMLPreElement>(shown)
  return (
    <section className="tool-output">
      <header className="tool-output-head">
        <span>{label}</span>
        <span className="tool-output-actions">
          {toggle}
          <CopyButton text={shown} label={`Скопировать: ${label.toLowerCase()}`} testId="tool-copy" />
        </span>
      </header>
      <pre ref={box} className={`tool-pre${whole ? ' is-whole' : ''}`} data-testid={testId}>
        <OutputText text={shown} />
      </pre>
    </section>
  )
}

/** The change itself, bounded like any other block. */
function Diff({
  hunks,
  path,
  numbers,
  language
}: {
  hunks: DiffHunk[]
  path: string
  numbers: boolean
  language?: string
}): JSX.Element {
  const { box, whole, toggle } = useClamp<HTMLDivElement>(hunks)
  return (
    <section className="tool-output">
      <header className="tool-output-head">
        <span>Изменения</span>
        {toggle}
      </header>
      <DiffView
        hunks={hunks}
        path={path}
        numbers={numbers}
        whole={whole}
        boxRef={box}
        {...(language !== undefined ? { language } : {})}
      />
    </section>
  )
}

/** How many rows of a list a card draws at once: each path in it is looked up on disk. */
export const LIST_PAGE = 50

/** A list of what was found; a long one shows its start and «Показать все». */
function Listed<T>({
  rows,
  render,
  className,
  testId
}: {
  rows: T[]
  render: (row: T, index: number) => JSX.Element
  className: string
  testId: string
}): JSX.Element | null {
  const [all, setAll] = useState(false)
  if (rows.length === 0) return null
  const shown = all ? rows : rows.slice(0, LIST_PAGE)
  return (
    <>
      <ul className={className} data-testid={testId}>
        {shown.map(render)}
      </ul>
      {rows.length > LIST_PAGE && (
        <button
          type="button"
          className="tool-output-more tool-list-more"
          data-testid="tool-list-more"
          onClick={() => setAll((v) => !v)}
        >
          {all ? 'Свернуть' : `Показать все ${rows.length}`}
        </button>
      )}
    </>
  )
}

/** Lines of a file with their numbers, as the file has them. */
function Numbered({ label, start, rows }: { label: string; start: number; rows: string[] }): JSX.Element {
  const { box, whole, toggle } = useClamp<HTMLDivElement>(rows)
  return (
    <section className="tool-output">
      <header className="tool-output-head">
        <span>{label}</span>
        {toggle}
      </header>
      <div ref={box} className={`tool-pre tool-numbered${whole ? ' is-whole' : ''}`}>
        {rows.map((row, i) => (
          <div key={i} className="tool-numbered-line">
            <span className="diff-no">{start + i}</span>
            <span className="diff-text">{row}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
