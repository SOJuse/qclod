import { expect, test } from 'vitest'
import { mcpParts, toolCategory } from '../../src/shared/toolCategory'

test.each([
  ['Read', 'read'], ['NotebookRead', 'read'],
  ['Glob', 'search'], ['LS', 'search'],
  ['Grep', 'search'], ['WebSearch', 'search'], ['WebFetch', 'search'], ['ToolSearch', 'search'],
  ['Edit', 'edit'], ['Write', 'edit'], ['MultiEdit', 'edit'], ['NotebookEdit', 'edit'],
  ['Bash', 'command'], ['PowerShell', 'command'], ['Monitor', 'command'], ['TaskStop', 'command'],
  ['KillShell', 'command'], ['BashOutput', 'command'], ['TaskOutput', 'command'],
  ['Agent', 'agent'], ['Task', 'agent'],
  ['mcp__github__create_issue', 'mcp'],
  ['TodoWrite', 'plan'], ['AskUserQuestion', 'plan'], ['ExitPlanMode', 'plan'], ['EnterPlanMode', 'plan'],
  ['Skill', 'other'], ['', 'other']
])('%s → %s', (name, category) => expect(toolCategory(name)).toBe(category))

test('mcpParts берёт сервер и всё после него', () => {
  expect(mcpParts('mcp__github__create_issue')).toEqual({ server: 'github', tool: 'create_issue' })
  expect(mcpParts('mcp__a__b__c')).toEqual({ server: 'a', tool: 'b__c' })
  expect(mcpParts('Read')).toBeNull()
})
