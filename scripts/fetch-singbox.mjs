// 1.0.3: vpn. Downloads the official sing-box (SagerNet/sing-box, GPL-3.0) into
// build/vendor/sing-box/ and checks the archive's and the binary's SHA-256
// against the sums pinned below. electron-builder ships the binary as
// extraResources (sing-box/) — a separate executable next to Qclod, run as a
// child process — and its licence and source notice as resources/licenses/.
//   node scripts/fetch-singbox.mjs [--platform win32|darwin|all]
// A mismatch is a stop: the files are deleted and the script fails.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SINGBOX_VERSION = '1.14.6'

/**
 * The archive sums are the release's own digests (GitHub's asset `digest`),
 * the binary sums were taken from the verified archives; a new version changes both here.
 */
export const SINGBOX_ASSETS = {
  win32: {
    asset: `sing-box-${SINGBOX_VERSION}-windows-amd64.zip`,
    folder: `sing-box-${SINGBOX_VERSION}-windows-amd64`,
    file: 'sing-box.exe',
    archiveSha256: 'c298c9c295d320ac838aa284a36121cd6f1450feb6768b56fa4ed59f0d24517b',
    sha256: 'fc8ccbf26ea9d351ec3d7484e6420427513aca2b3d9520b5d68f23efa2f7d419'
  },
  darwin: {
    asset: `sing-box-${SINGBOX_VERSION}-darwin-arm64.tar.gz`,
    folder: `sing-box-${SINGBOX_VERSION}-darwin-arm64`,
    file: 'sing-box',
    archiveSha256: '86846438c4e4f1ae15dacf3567fe8cedbc33381162d0a474d921755683aa8174',
    sha256: '723e877786b9c5f0b01a7b7402ba9db4d4d8ab6d70fe4022d2de5f117657e71e'
  }
}

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dir = join(root, 'build', 'vendor', 'sing-box')
const licenses = join(dir, 'licenses')

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** Windows' own bsdtar reads .zip; Git's GNU tar on PATH would not. */
const tarBin = () =>
  process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'

const NOTICE = `sing-box ${SINGBOX_VERSION} (https://github.com/SagerNet/sing-box)
Copyright (C) SagerNet. Licensed under the GNU General Public License v3.0 or later (LICENSE next to this file).

Qclod runs sing-box as a separate program (resources/sing-box/) and talks to it
only over local network ports; it is shipped unmodified, as built by its authors.
The complete corresponding source code of this version:
  https://github.com/SagerNet/sing-box/tree/v${SINGBOX_VERSION}
  https://github.com/SagerNet/sing-box/archive/refs/tags/v${SINGBOX_VERSION}.tar.gz
`

async function fetchOne(platform) {
  const a = SINGBOX_ASSETS[platform]
  const dest = join(dir, a.file)
  const licenseDest = join(licenses, 'sing-box-LICENSE.txt')
  if (existsSync(dest) && sha256(readFileSync(dest)) === a.sha256 && existsSync(licenseDest)) {
    console.log(`sing-box ${platform}: уже на месте`)
    return
  }
  const url = `https://github.com/SagerNet/sing-box/releases/download/v${SINGBOX_VERSION}/${a.asset}`
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`sing-box ${platform}: ${res.status} ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  const got = sha256(buf)
  if (got !== a.archiveSha256) throw new Error(`sing-box ${platform}: SHA-256 архива не совпал (${got})`)

  // The archive goes into an empty folder of its own; only two files leave it.
  const work = mkdtempSync(join(tmpdir(), 'qclod-singbox-'))
  try {
    const archive = join(work, a.asset)
    writeFileSync(archive, buf)
    const out = join(work, 'x')
    mkdirSync(out)
    execFileSync(tarBin(), ['-xf', archive, '-C', out], { stdio: 'inherit' })
    const bin = readFileSync(join(out, a.folder, a.inArchive ?? a.file))
    const binSha = sha256(bin)
    if (binSha !== a.sha256) throw new Error(`sing-box ${platform}: SHA-256 программы не совпал (${binSha})`)
    mkdirSync(licenses, { recursive: true })
    const tmp = `${dest}.part`
    writeFileSync(tmp, bin)
    if (platform === 'darwin') chmodSync(tmp, 0o755)
    rmSync(dest, { force: true })
    renameSync(tmp, dest)
    copyFileSync(join(out, a.folder, 'LICENSE'), licenseDest)
    writeFileSync(join(licenses, 'sing-box-NOTICE.txt'), NOTICE)
    console.log(`sing-box ${platform}: ${SINGBOX_VERSION}, ${bin.length} байт, SHA-256 сошёлся`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--platform')
  const want = i > 0 ? process.argv[i + 1] : process.platform
  const list = want === 'all' ? Object.keys(SINGBOX_ASSETS) : [want]
  for (const p of list) {
    if (!SINGBOX_ASSETS[p]) {
      console.error(`нет sing-box для ${p}`)
      process.exit(1)
    }
    await fetchOne(p).catch((e) => {
      console.error(String(e.message ?? e))
      process.exit(1)
    })
  }
}
