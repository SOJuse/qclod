// `npm run mac:shots`: what the Mac runner drew, onto this machine. Takes the
// latest finished `ci` run of the current branch and downloads its Mac
// artifacts into tests/.artifacts/ci/:
//   visual-baselines-macos-latest/  the baselines as the Mac has them (tests/e2e/visual.spec.ts)
//   e2e-macos-latest/               shots, and for a failed test its actual/diff images and trace
// and, from the latest `release` run of the branch (a push to ci/** or release/**):
//   mac-shots/                      the real title bar with the traffic lights (tests/e2e/mac.spec.ts)
// Needs the GitHub CLI, logged in (`gh auth login`).
//   node scripts/visual-fetch.mjs [--os windows-latest] [--branch name] [--run id]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = join(root, 'tests', '.artifacts', 'ci')

const args = process.argv.slice(2)
const arg = (name) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const os = arg('os') ?? 'macos-latest'

function run(cmd, cmdArgs) {
  return execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

try {
  run('gh', ['--version'])
} catch {
  console.error('нужен GitHub CLI: https://cli.github.com, затем gh auth login')
  process.exit(1)
}

const branch = arg('branch') ?? run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])

/** The latest finished run of a workflow on the branch, or null. */
function latestRun(workflow) {
  const list = JSON.parse(
    run('gh', ['run', 'list', '--workflow', workflow, '--branch', branch, '--limit', '20', '--json', 'databaseId,status,conclusion,createdAt,url'])
  )
  return list.find((r) => r.status === 'completed') ?? null
}

/** Downloads one artifact of a run into its own folder; false when the run has none by that name. */
function download(runId, name) {
  const dir = join(out, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  try {
    run('gh', ['run', 'download', String(runId), '--name', name, '--dir', dir])
  } catch {
    rmSync(dir, { recursive: true, force: true })
    return false
  }
  return readdirSync(dir).length > 0
}

let got = 0
const ci = arg('run') ? { databaseId: arg('run'), url: `run ${arg('run')}` } : latestRun('ci.yml')
if (!ci) {
  console.log(`у ветки ${branch} нет завершённых запусков ci — откройте pull request или запустите ci вручную (Actions → ci → Run workflow)`)
} else {
  console.log(`ci: ${ci.url}${ci.conclusion ? ` (${ci.conclusion})` : ''}`)
  for (const name of [`visual-baselines-${os}`, `e2e-${os}`]) {
    const ok = download(ci.databaseId, name)
    console.log(`  ${ok ? 'скачано' : 'нет в этом запуске'}: ${name}`)
    if (ok) got++
  }
}

if (os === 'macos-latest' && !arg('run')) {
  const release = latestRun('release.yml')
  if (release) {
    const ok = download(release.databaseId, 'mac-shots')
    console.log(`release: ${release.url}\n  ${ok ? 'скачано' : 'нет в этом запуске'}: mac-shots`)
    if (ok) got++
  }
}

if (got === 0) {
  console.error('ничего не скачано')
  process.exit(1)
}
console.log(`лежит в ${out}`)
