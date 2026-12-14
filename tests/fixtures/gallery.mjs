/**
 * The rendering gallery: one conversation with every row the ribbon can draw
 * and every Markdown construct the agent writes, for looking at them all in
 * one place (tests/e2e/gallery.spec.ts) and for noticing when one of them
 * stops being produced (tests/unit/gallery.test.ts).
 *
 * A script for the fake SDK, not a transcript: the fake plays it live, so the
 * rows come through the same RibbonBuilder path as a real session's.
 *
 * Where the shapes come from. Tool inputs and `output` (tool_use_result) follow
 * sdk-tools.d.ts of the pinned SDK: FileReadOutput, FileEditOutput,
 * FileWriteOutput, GlobOutput, GrepOutput, NotebookEditOutput, BashOutput,
 * WebFetchOutput, WebSearchOutput, MonitorOutput. Not in that file, so NOT
 * checked against anything: PowerShell (written like BashOutput), MultiEdit and
 * LS (tools of older CLIs: MultiEdit like FileEditOutput with `edits`, LS as
 * plain text), ToolSearch, Skill and SendUserFile (text results only), the MCP
 * call and `FutureTool` (deliberately unknown). `isCompactSummary` is a key of
 * a transcript line, not of a live SDK message: the live CLI does not send the
 * summary this way, the gallery does so that the folded summary can be seen.
 *
 * Deterministic: no pauses that matter, no clock in what is drawn except the
 * turn-end time and the limit's reset time.
 */

/** A 1×1 PNG. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const ROOT = 'C:\\проект'
const file = (name) => `${ROOT}\\src\\${name}`

const text = (lines) => ({ kind: 'text', text: lines.join('\n') })

// ---------------------------------------------------------------- markdown

const MD_BLOCKS = [
  '# Заголовок первого уровня',
  '',
  'Обычный абзац: **жирный**, *курсив*, _тоже курсив_, ***жирный курсив***, ~~зачёркнутый~~ и `код в строке`.',
  'Вторая строка того же абзаца.',
  '',
  '## Заголовок второго уровня',
  '### Заголовок третьего уровня',
  '#### Заголовок четвёртого уровня',
  '##### Заголовок пятого уровня',
  '###### Заголовок шестого уровня',
  '',
  'Что не должно стать курсивом: 2 * 3 * 4, snake_case_name, a_b_c, а **жирное**слитно — жирное.',
  '',
  'Код с обратными кавычками внутри: `` `a` `` и с пробелами по краям: ` x `.',
  '',
  String.raw`Путь Windows без кавычек: C:\Users\x\file.ts и C:\проект\src\auth.ts, экранированная \*звёздочка\*.`,
  '',
  'Ссылки: [документация](https://example.com/docs), голая https://example.com/a/b. Потом www.example.com, и',
  'со скобками https://ru.wikipedia.org/wiki/Rust_(язык_программирования) (а эта https://example.com/x) в скобках).',
  '',
  'Сырой HTML остаётся текстом: <script>alert(1)</script> и <img src=x onerror=alert(1)>,',
  'а [опасная ссылка](javascript:alert(1)) никуда не ведёт.',
  '',
  '---',
  '',
  '> Цитата в одну строку.',
  '> И вторая, с `кодом` и **выделением**.',
  '>',
  '> - список внутри цитаты'
]

const MD_LISTS = [
  '## Списки',
  '',
  '- первый пункт',
  '- второй пункт',
  '  - вложенный',
  '    - ещё глубже',
  '  - второй вложенный',
  '- третий пункт',
  '',
  '3. нумерация с трёх',
  '4. четыре',
  '   1. вложенный нумерованный',
  '   2. и ещё',
  '5. пять',
  '',
  '- пункт из двух абзацев',
  '',
  '  Второй абзац того же пункта.',
  '',
  '  ```ts',
  '  const inside = "блок кода внутри пункта"',
  '  ```',
  '',
  '- следующий пункт',
  '',
  '- [x] сделано',
  '- [ ] не сделано',
  '- [x] сделано с `кодом`'
]

const MD_TABLES = [
  '## Таблицы',
  '',
  '| Слева | По центру | Справа |',
  '| :--- | :---: | ---: |',
  '| `a \\| b` | да | 1 |',
  '| длинная ячейка с **выделением** | нет | 1 024 |',
  '| третья | — | 3,5 |',
  '',
  'Таблица сразу после строки абзаца, без пустой строки:',
  '| файл | строк |',
  '| --- | --- |',
  '| auth.ts | 120 |',
  '| token.ts | 48 |'
]

const MD_CODE = [
  '## Код',
  '',
  '```ts',
  '/* Блочный комментарий',
  '   на две строки */',
  'export async function refresh(token: string): Promise<Token> {',
  '  const url = `https://api.example.com/${token}',
  '    ?retry=${3}`',
  "  return fetch(url).then((r) => r.json()) // don't cache",
  '}',
  '```',
  '',
  '```python',
  'def area(radius: float) -> float:',
  '    """Площадь круга.',
  '',
  '    Строка документации на несколько строк.',
  '    """',
  "    return 3.14159 * radius ** 2  # it's approximate",
  '```',
  '',
  '```bash',
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'for f in src/*.ts; do echo "файл: $f"; done # перебор',
  '```',
  '',
  '```css',
  '/* цвета — только из токенов */',
  '.row-agent { color: #fff; margin: 0 auto; } /* #fff здесь не комментарий */',
  'a[href^="//"] { text-decoration: none; }',
  '```',
  '',
  '```html',
  '<!-- комментарий',
  '     на две строки -->',
  '<a href="https://example.com" class="link">don\'t stop</a>',
  '```',
  '',
  '```json',
  '{ "name": "qclod", "private": true, "count": 3, "url": "https://example.com//x" }',
  '```',
  '',
  '```sql',
  '-- последние чаты',
  "SELECT id, title FROM chats WHERE title <> 'don''t' ORDER BY at DESC LIMIT 10; /* всё */",
  '```',
  '',
  '```rust',
  "fn longest<'a>(a: &'a str, b: &'a str) -> &'a str {",
  "    if a.len() > b.len() { a } else { b } // 'a — время жизни",
  '}',
  '```',
  '',
  'Без языка — решётки и апострофы остаются текстом:',
  '',
  '```',
  '# это не комментарий',
  "don't treat this as a string",
  '#include <stdio.h>',
  'color: #fff',
  '```',
  '',
  'Четыре кавычки, внутри — три:',
  '',
  '````markdown',
  'Пример блока:',
  '',
  '```ts',
  'const x = 1',
  '```',
  '````',
  '',
  'Конец раздела.'
]

// ------------------------------------------------------------------- tools

const READ_OUTPUT = (name, lines) => ({
  type: 'text',
  file: { filePath: file(name), content: lines.join('\n'), numLines: lines.length, startLine: 1, totalLines: lines.length }
})

const read = (name) => ({
  kind: 'tool',
  name: 'Read',
  input: { file_path: file(name) },
  result: `1\texport const name = '${name}'\n2\texport default name`,
  output: READ_OUTPUT(name, [`export const name = '${name}'`, 'export default name'])
})

/** Two hunks far apart in one file. */
const TWO_HUNKS = [
  {
    oldStart: 3,
    oldLines: 3,
    newStart: 3,
    newLines: 4,
    lines: [' import { api } from "./api"', '-const TTL = 60', '+const TTL = 300', '+const RETRIES = 3', ' ']
  },
  {
    oldStart: 120,
    oldLines: 4,
    newStart: 121,
    newLines: 3,
    lines: [' export function refresh() {', '-  // TODO: повторить', '-  return api.post("/refresh")', '+  return retry(() => api.post("/refresh"), RETRIES)', ' }']
  }
]

const TOOLS = [
  text(['## Инструменты', '', 'Каждый вызов — отдельной строкой: между ними текст, чтобы они не сложились в группу.']),
  read('auth.ts'),
  text(['Поиск файлов (Glob):']),
  {
    kind: 'tool',
    name: 'Glob',
    input: { pattern: 'src/**/*.ts', path: ROOT },
    result: [file('auth.ts'), file('token.ts'), file('api.ts')].join('\n'),
    output: { durationMs: 12, numFiles: 3, filenames: [file('auth.ts'), file('token.ts'), file('api.ts')], truncated: false }
  },
  text(['Поиск по содержимому (Grep):']),
  {
    kind: 'tool',
    name: 'Grep',
    input: { pattern: 'refresh\\(', path: `${ROOT}\\src`, output_mode: 'content' },
    result: 'src/auth.ts:120:export function refresh() {\nsrc/token.ts:14:  await refresh()',
    output: {
      mode: 'content',
      numFiles: 2,
      filenames: [],
      content: 'src/auth.ts:120:export function refresh() {\nsrc/token.ts:14:  await refresh()',
      numLines: 2
    }
  },
  text(['Список файлов (LS):']),
  {
    kind: 'tool',
    name: 'LS',
    input: { path: `${ROOT}\\src` },
    result: `- ${ROOT}\\src\\\n  - api.ts\n  - auth.ts\n  - token.ts\n  - ui\\\n    - App.tsx`
  },
  text(['Правка (Edit):']),
  {
    kind: 'tool',
    name: 'Edit',
    input: { file_path: file('auth.ts'), old_string: 'const TTL = 60', new_string: 'const TTL = 300' },
    result: `The file ${file('auth.ts')} has been updated successfully.`,
    output: {
      filePath: file('auth.ts'),
      oldString: 'const TTL = 60',
      newString: 'const TTL = 300',
      originalFile: null,
      structuredPatch: [
        { oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: [' import { api } from "./api"', '-const TTL = 60', '+const TTL = 300', ' '] }
      ],
      userModified: false,
      replaceAll: false
    }
  },
  text(['Новый файл (Write):']),
  {
    kind: 'tool',
    name: 'Write',
    input: { file_path: file('retry.ts'), content: 'export function retry<T>(run: () => Promise<T>, times: number): Promise<T> {\n  return run().catch((err) => (times > 1 ? retry(run, times - 1) : Promise.reject(err)))\n}\n' },
    result: `File created successfully at: ${file('retry.ts')}`,
    output: {
      type: 'create',
      filePath: file('retry.ts'),
      content: 'export function retry<T>(run: () => Promise<T>, times: number): Promise<T> {\n  return run().catch((err) => (times > 1 ? retry(run, times - 1) : Promise.reject(err)))\n}\n',
      structuredPatch: [],
      originalFile: null
    }
  },
  text(['Перезапись файла (Write):']),
  {
    kind: 'tool',
    name: 'Write',
    input: { file_path: file('token.ts'), content: 'export const TOKEN_KEY = "token"\nexport const TTL = 300\n' },
    result: `The file ${file('token.ts')} has been updated successfully.`,
    output: {
      type: 'update',
      filePath: file('token.ts'),
      content: 'export const TOKEN_KEY = "token"\nexport const TTL = 300\n',
      structuredPatch: [
        { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' export const TOKEN_KEY = "token"', '-export const TTL = 60', '+export const TTL = 300'] }
      ],
      originalFile: null
    }
  },
  text(['Несколько правок одного файла (MultiEdit), два далёких куска:']),
  {
    kind: 'tool',
    name: 'MultiEdit',
    input: {
      file_path: file('auth.ts'),
      edits: [
        { old_string: 'const TTL = 60', new_string: 'const TTL = 300\nconst RETRIES = 3' },
        { old_string: '  // TODO: повторить\n  return api.post("/refresh")', new_string: '  return retry(() => api.post("/refresh"), RETRIES)' }
      ]
    },
    result: `Applied 2 edits to ${file('auth.ts')}`,
    output: {
      filePath: file('auth.ts'),
      edits: [
        { old_string: 'const TTL = 60', new_string: 'const TTL = 300\nconst RETRIES = 3', replace_all: false },
        { old_string: '  // TODO: повторить\n  return api.post("/refresh")', new_string: '  return retry(() => api.post("/refresh"), RETRIES)', replace_all: false }
      ],
      originalFileContents: '',
      structuredPatch: TWO_HUNKS,
      userModified: false
    }
  },
  text(['Правка блокнота (NotebookEdit):']),
  {
    kind: 'tool',
    name: 'NotebookEdit',
    input: { notebook_path: `${ROOT}\\notes\\report.ipynb`, cell_id: 'c3', new_source: 'df = load()\ndf.describe()', cell_type: 'code', edit_mode: 'replace' },
    result: 'Updated cell c3 with df = load()\ndf.describe()',
    output: {
      new_source: 'df = load()\ndf.describe()',
      old_source: 'df = load()\ndf.head()',
      cell_id: 'c3',
      cell_type: 'code',
      language: 'python',
      edit_mode: 'replace',
      notebook_path: `${ROOT}\\notes\\report.ipynb`,
      original_file: '',
      updated_file: ''
    }
  },
  text(['Команда (Bash): цвета терминала, stderr и очень длинная строка.']),
  {
    kind: 'tool',
    name: 'Bash',
    input: { command: 'npm test -- --reporter=dot', description: 'Прогнать тесты' },
    result: 'PASS tests/unit/auth.test.ts',
    output: {
      stdout: [
        '\u001b[32mPASS\u001b[0m tests/unit/auth.test.ts',
        '\u001b[1m\u001b[31mFAIL\u001b[39m\u001b[22m tests/unit/token.test.ts',
        `длинная строка: ${'abcdefghij'.repeat(300)}`,
        'Tests: 1 failed, 41 passed'
      ].join('\n'),
      stderr: '\u001b[33mwarn\u001b[0m deprecated option --reporter=dot',
      interrupted: false
    }
  },
  text(['Команда PowerShell:']),
  {
    kind: 'tool',
    name: 'PowerShell',
    input: { command: 'Get-ChildItem -Recurse src | Measure-Object', description: 'Сосчитать файлы' },
    result: 'Count    : 42',
    output: { stdout: 'Count    : 42\nAverage  :\nSum      :', stderr: '', interrupted: false }
  },
  text(['Страница (WebFetch):']),
  {
    kind: 'tool',
    name: 'WebFetch',
    input: { url: 'https://example.com/docs/refresh', prompt: 'Как обновляется токен?' },
    result: 'Токен обновляется запросом POST /refresh раз в пять минут.',
    output: {
      bytes: 48213,
      code: 200,
      codeText: 'OK',
      result: 'Токен обновляется запросом POST /refresh раз в пять минут.',
      durationMs: 840,
      url: 'https://example.com/docs/refresh'
    }
  },
  text(['Поиск в сети (WebSearch):']),
  {
    kind: 'tool',
    name: 'WebSearch',
    input: { query: 'oauth refresh token rotation' },
    result: 'Web search results for query: "oauth refresh token rotation"',
    output: {
      query: 'oauth refresh token rotation',
      results: [
        {
          tool_use_id: 'srvtoolu_gallery',
          content: [
            { title: 'Refresh Token Rotation', url: 'https://example.com/rotation' },
            { title: 'OAuth 2.0 Security Best Current Practice', url: 'https://example.org/bcp' }
          ]
        },
        'Ротация выдаёт новый refresh-токен при каждом обновлении.'
      ],
      durationSeconds: 1.4
    }
  },
  text(['Поиск инструментов (ToolSearch) и навык (Skill):']),
  { kind: 'tool', name: 'ToolSearch', input: { query: 'select:SendMessage', max_results: 5 }, result: 'Found 1 tool: SendMessage' },
  text(['Навык:']),
  { kind: 'tool', name: 'Skill', input: { skill: 'code-review', args: '--fix' }, result: 'Launching skill: code-review' },
  text(['Наблюдение (Monitor):']),
  {
    kind: 'tool',
    name: 'Monitor',
    input: { description: 'Ждать конца сборки', timeout_ms: 60000, command: 'npm run build' },
    result: 'Monitor started',
    output: { taskId: 'b1a2c3d4', timeoutMs: 60000 }
  },
  text(['Вызов MCP:']),
  {
    kind: 'tool',
    name: 'mcp__github__create_issue',
    input: { owner: 'SOJuse', repo: 'qclod', title: 'Токен не обновляется', labels: ['bug', 'auth'] },
    result: '{"number": 15, "url": "https://github.com/SOJuse/qclod/issues/15"}'
  },
  text(['Инструмент, которого Qclod не знает:']),
  { kind: 'tool', name: 'FutureTool', input: { mode: 'fast', depth: 2, flags: { dry: true } }, result: 'сделано за 3 шага\nничего не изменено' },
  text(['Файл и картинка, которые агент передаёт человеку (карточка вложения):']),
  {
    kind: 'tool',
    name: 'SendUserFile',
    input: { files: [`${ROOT}\\docs\\report.md`, file('auth.ts')], caption: 'Отчёт и исправленный файл' },
    result: [
      { type: 'text', text: 'Files sent.' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PIXEL } }
    ]
  }
]

const ERRORS = [
  text(['## Ошибки инструментов', '', 'Карточка с ошибкой открывается сама.']),
  {
    kind: 'toolError',
    name: 'Bash',
    input: { command: 'npm run biuld', description: 'Собрать' },
    error: 'Exit code 1\nnpm error Missing script: "biuld"\nnpm error Did you mean this?\nnpm error   npm run build',
    output: { stdout: '', stderr: 'npm error Missing script: "biuld"', interrupted: false }
  },
  text(['Ошибка правки:']),
  {
    kind: 'toolError',
    name: 'Edit',
    input: { file_path: file('auth.ts'), old_string: 'const TTL = 61', new_string: 'const TTL = 300' },
    error: 'String to replace not found in file.\nString: const TTL = 61'
  },
  text(['Ошибка чтения:']),
  { kind: 'toolError', name: 'Read', input: { file_path: file('missing.ts') }, error: 'File does not exist.' },
  text(['Ошибка поиска и ошибка MCP:']),
  { kind: 'toolError', name: 'Grep', input: { pattern: '(' }, error: 'regex parse error: unclosed group' },
  text(['MCP:']),
  { kind: 'toolError', name: 'mcp__github__create_issue', input: { owner: 'SOJuse', repo: 'нет-такого' }, error: 'Not Found' },
  text(['Ошибка без текста:']),
  { kind: 'toolError', name: 'FutureTool', input: {}, error: '' }
]

const GROUPS = [
  text(['## Группы вызовов', '', 'Три чтения подряд складываются в одну строку:']),
  read('auth.ts'),
  read('token.ts'),
  read('api.ts'),
  text(['Команды подряд, одна с ошибкой, между ними — мысль:']),
  { kind: 'tool', name: 'Bash', input: { command: 'git status --short' }, result: ' M src/auth.ts', output: { stdout: ' M src/auth.ts', stderr: '', interrupted: false } },
  { kind: 'thinking', text: 'Изменён один файл; посмотрю разницу.' },
  { kind: 'toolError', name: 'Bash', input: { command: 'git diff --stta' }, error: 'error: invalid option: --stta', output: { stdout: '', stderr: 'error: invalid option: --stta', interrupted: false } },
  { kind: 'tool', name: 'Bash', input: { command: 'git diff --stat' }, result: ' src/auth.ts | 4 ++--', output: { stdout: ' src/auth.ts | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)', stderr: '', interrupted: false } },
  text(['Поиски подряд (Glob и Grep — одна группа):']),
  { kind: 'tool', name: 'Glob', input: { pattern: '**/*.test.ts' }, result: 'tests/unit/auth.test.ts', output: { durationMs: 8, numFiles: 1, filenames: ['tests/unit/auth.test.ts'], truncated: false } },
  { kind: 'tool', name: 'Grep', input: { pattern: 'TTL' }, result: 'src/auth.ts\nsrc/token.ts', output: { mode: 'files_with_matches', numFiles: 2, filenames: ['src/auth.ts', 'src/token.ts'] } },
  text(['Правки подряд:']),
  { kind: 'tool', name: 'Edit', input: { file_path: file('api.ts'), old_string: 'a', new_string: 'b' }, result: 'ok', output: { filePath: file('api.ts'), oldString: 'a', newString: 'b', originalFile: null, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }], userModified: false, replaceAll: false } },
  { kind: 'tool', name: 'Edit', input: { file_path: file('token.ts'), old_string: 'c', new_string: 'd' }, result: 'ok', output: { filePath: file('token.ts'), oldString: 'c', newString: 'd', originalFile: null, structuredPatch: [{ oldStart: 7, oldLines: 1, newStart: 7, newLines: 1, lines: ['-c', '+d'] }], userModified: false, replaceAll: false } }
]

const AGENTS = [
  text(['## Агенты']),
  {
    kind: 'subagent',
    name: 'Обзор авторизации',
    agentType: 'Explore',
    agentId: 'a0000000000000001',
    label: 'auth-review',
    prompt: 'Прочитай src/auth.ts и скажи, почему токен не обновляется.',
    model: 'claude-haiku-4-5',
    progress: [{ tokens: 5200, toolUses: 2, durationMs: 4000, lastTool: 'Read', summary: 'читает auth.ts' }],
    stats: { totalTokens: 15400, totalDurationMs: 42000, totalToolUseCount: 4 },
    report: [
      '## Отчёт',
      '',
      'Токен не обновляется, потому что `refresh()` вызывается **один раз**.',
      '',
      '| файл | строка |',
      '| --- | ---: |',
      '| auth.ts | 120 |',
      '',
      '```ts',
      'setInterval(refresh, TTL * 1000)',
      '```'
    ].join('\n'),
    steps: [
      { kind: 'thinking', text: 'Начну с файла авторизации.' },
      { kind: 'text', text: 'Смотрю, где вызывается `refresh()`.' },
      read('auth.ts'),
      { kind: 'tool', name: 'Grep', input: { pattern: 'refresh' }, result: 'src/auth.ts', output: { mode: 'files_with_matches', numFiles: 1, filenames: ['src/auth.ts'] } },
      { kind: 'toolError', name: 'Read', input: { file_path: file('legacy.ts') }, error: 'File does not exist.' },
      {
        kind: 'subagent',
        name: 'Проверка тестов',
        agentType: 'general-purpose',
        agentId: 'a0000000000000002',
        stats: { totalTokens: 3100, totalDurationMs: 9000, totalToolUseCount: 1 },
        report: 'Тесты на обновление токена есть, но отключены (`test.skip`).',
        steps: [
          { kind: 'tool', name: 'Bash', input: { command: 'npx vitest run tests/unit/auth.test.ts' }, result: '1 skipped', output: { stdout: '1 skipped', stderr: '', interrupted: false } }
        ]
      },
      { kind: 'text', text: 'Причина найдена, пишу отчёт.' }
    ]
  },
  {
    kind: 'backgroundAgent',
    name: 'Долгая сборка в фоне',
    agentType: 'general-purpose',
    agentId: 'a0000000000000003',
    progress: [{ tokens: 800, toolUses: 1, durationMs: 1500, lastTool: 'Bash', summary: 'собирает проект' }],
    finish: { status: 'completed', summary: 'Сборка прошла: 0 ошибок, 2 предупреждения.', tokens: 2400, toolUses: 3, durationMs: 6000 }
  }
]

/** What the gallery asks the person; the spec and the unit test answer these. */
export const GALLERY_ASKS = {
  allow: { name: 'Bash', input: { command: 'npm install', description: 'Поставить зависимости' } },
  deny: { name: 'Bash', input: { command: 'rm -rf build', description: 'Удалить сборку' } },
  question: 'Какую стратегию обновления выбрать?',
  options: ['По таймеру', 'По ошибке 401', 'И то и другое'],
  plan: ['## План', '', '1. Вынести `TTL` в настройки', '2. Запускать `refresh()` по таймеру', '3. Включить отключённый тест', '', '- [ ] проверить на медленной сети'].join('\n')
}

const CARDS = [
  text(['## Разрешения, вопрос и план', '', 'После ответа от каждого остаётся строка-итог.']),
  // The card takes focus only once the window has been in front for a while.
  { kind: 'thinking', text: 'Нужно спросить разрешение: команда меняет папку проекта.', ms: 1300 },
  { kind: 'askPermission', ...GALLERY_ASKS.allow },
  { kind: 'askPermission', ...GALLERY_ASKS.deny },
  { kind: 'askQuestion', question: GALLERY_ASKS.question, header: 'Стратегия', options: GALLERY_ASKS.options },
  { kind: 'plan', plan: GALLERY_ASKS.plan }
]

const REST = [
  text(['## Список дел, сжатие и заметки']),
  {
    kind: 'todo',
    items: [
      { content: 'Найти причину', status: 'completed', activeForm: 'Ищу причину' },
      { content: 'Исправить refresh()', status: 'in_progress', activeForm: 'Исправляю refresh()' },
      { content: 'Включить тест', status: 'pending', activeForm: 'Включаю тест' }
    ]
  },
  { kind: 'compact', preTokens: 168000, postTokens: 41000, trigger: 'auto' },
  {
    kind: 'raw',
    message: {
      type: 'user',
      isCompactSummary: true,
      message: {
        role: 'user',
        content: 'This session is being continued from a previous conversation.\n\n1. Причина найдена: refresh() вызывается один раз.\n2. Осталось: таймер и тест.'
      }
    }
  },
  // The CLI's own answer to a command it does not run here: an info notice with a way out.
  {
    kind: 'raw',
    message: {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "/chrome isn't available in this environment." }] }
    }
  },
  {
    kind: 'raw',
    message: {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Unknown command: /galery' }] }
    }
  },
  // A message type the ribbon has never heard of: ignored, never an error.
  { kind: 'raw', message: { type: 'future_event', subtype: 'something_new', payload: { n: 1 } } },
  { kind: 'textStream', pieces: ['Этот ответ ', 'пришёл потоком, ', 'по кускам: **готово**.'] },
  text(['Итог: всё показано. Напишите что угодно — следующий ход упрётся в лимит.'])
]

/** The first turn: played at once, as a message «already sent». */
export const GALLERY_STEPS = [
  // What the person sent, with a picture: the bubble is built from the stream.
  {
    kind: 'raw',
    message: {
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Покажи всё, что умеет лента: разметку, инструменты, агентов и карточки.\nВторая строка сообщения.' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PIXEL } }
        ]
      }
    }
  },
  { kind: 'thinking', text: 'Пройду по порядку: сначала разметка, потом инструменты, агенты и карточки.\n\nМысль из двух абзацев.' },
  text(MD_BLOCKS),
  text(MD_LISTS),
  text(MD_TABLES),
  text(MD_CODE),
  ...TOOLS,
  ...ERRORS,
  ...GROUPS,
  ...AGENTS,
  ...CARDS,
  ...REST
]

/** Every tool name the first turn calls as an ordinary card. */
export const GALLERY_TOOLS = [
  'Read', 'Glob', 'Grep', 'LS', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell',
  'WebFetch', 'WebSearch', 'ToolSearch', 'Skill', 'Monitor', 'mcp__github__create_issue', 'FutureTool', 'SendUserFile'
]

/**
 * The whole scenario. The second message the person sends (any text) runs
 * into the subscription limit: that row needs a turn of its own, since the
 * limit ends the turn it comes in as failed.
 */
export const GALLERY_SCRIPT = {
  sessionId: '6a11e7a0-0000-4000-8000-000000000001',
  init: { mcpServers: [{ name: 'github', status: 'connected' }] },
  steps: GALLERY_STEPS,
  nextTurn: [{ kind: 'limitHit', resetsInMs: 3 * 60 * 60 * 1000 }]
}
