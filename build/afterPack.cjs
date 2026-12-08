// electron-builder's one afterPack hook, between packing and the installer/DMG.
//  1. Electron's fuses (stage 6, I8; scripts/fuses.cjs) on every platform: set
//     before any signature so the signature covers them. Not in the e2e package
//     (dist-e2e): Playwright drives the app through the Node inspector the
//     fuses switch off, and that build is never shipped.
//  2. Mac: node-pty's spawn-helper gets its executable bit back. The npm package
//     of node-pty 1.1.0 ships prebuilds/darwin-*/spawn-helper as 0644, and every
//     terminal then fails with «posix_spawnp failed» (1.0.3).
//  3. Ad-hoc signing of the Mac app (identity "-"): no Apple account, but Apple
//     Silicon refuses to run a binary with no signature at all. electron-builder
//     25 does not accept "-" as an identity, so it is signed here. `--deep` signs
//     only the bundle's own code places (Frameworks, MacOS), not the Mach-O
//     files under Resources (app.asar.unpacked's .node files, spawn-helper,
//     sing-box): those are signed one by one first, then the whole .app.
const { execFileSync } = require('node:child_process')
const { chmodSync, existsSync, lstatSync, openSync, readSync, closeSync, readdirSync } = require('node:fs')
const { basename, join } = require('node:path')
const fuses = require('../scripts/fuses.cjs')

// Mach-O, both byte orders, 32/64-bit, and universal ("fat") files.
const MACHO = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca'])

function isMachO(file) {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(4)
    return readSync(fd, head, 0, 4, 0) === 4 && MACHO.has(head.toString('hex'))
  } finally {
    closeSync(fd)
  }
}

function machOFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = lstatSync(p)
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) machOFiles(p, out)
    else if (st.isFile() && st.size >= 4 && isMachO(p)) out.push(p)
  }
  return out
}

module.exports = async function afterPack(context) {
  if (basename(context.outDir) === 'dist-e2e') console.log('  • fuses left as they are: the e2e package')
  else await fuses.afterPack(context)

  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const resources = join(app, 'Contents', 'Resources')

  const pty = join(resources, 'app.asar.unpacked', 'node_modules', 'node-pty')
  const helpers = ['prebuilds/darwin-arm64', 'prebuilds/darwin-x64', 'build/Release']
    .map((d) => join(pty, d, 'spawn-helper'))
    .filter((p) => existsSync(p))
  if (helpers.length === 0) throw new Error(`afterPack: node-pty spawn-helper not found under ${pty}`)
  for (const h of helpers) {
    chmodSync(h, 0o755)
    console.log(`  • chmod 755 ${h.slice(resources.length + 1)}`)
  }

  // A failure of any command throws and stops the build.
  for (const bin of machOFiles(resources)) {
    execFileSync('codesign', ['--force', '--sign', '-', bin], { stdio: 'inherit' })
    console.log(`  • ad-hoc signed ${bin.slice(resources.length + 1)}`)
  }
  execFileSync('codesign', ['--force', '--deep', '-s', '-', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
}
