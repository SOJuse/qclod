// Tool categories (spec 5.3): drive the icon and the left rule of an action card, and how a run of calls folds.
// An error is a card state, not a category.

export type ToolCategory = 'read' | 'search' | 'edit' | 'command' | 'agent' | 'mcp' | 'plan' | 'other'

const RULES: ReadonlyArray<readonly [RegExp, ToolCategory]> = [
  [/^mcp__/, 'mcp'],
  [/^(Read|NotebookRead)$/, 'read'],
  // Glob and LS look for files rather than read them: a run of them is «Искал», not «Прочитал N файлов».
  [/^(Grep|Glob|LS|WebSearch|WebFetch|ToolSearch)$/, 'search'],
  [/^(Edit|Write|MultiEdit|NotebookEdit)$/, 'edit'],
  [/^(Bash|PowerShell|Monitor|TaskStop|KillShell|BashOutput|TaskOutput)$/, 'command'],
  [/^(Agent|Task)$/, 'agent'],
  [/^(TodoWrite|AskUserQuestion|ExitPlanMode|EnterPlanMode)$/, 'plan']
]

export function toolCategory(name: string): ToolCategory {
  return RULES.find(([re]) => re.test(name))?.[1] ?? 'other'
}

/** `mcp__srv__a__b` → `{ server: 'srv', tool: 'a__b' }`; null for a non-MCP name. */
export function mcpParts(name: string): { server: string; tool: string } | null {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null
  const rest = name.slice(5)
  const i = rest.indexOf('__')
  return i > 0 && i < rest.length - 2 ? { server: rest.slice(0, i), tool: rest.slice(i + 2) } : null
}
