import type { Page } from '@playwright/test'

/**
 * The Mac's title bar for e2e. Where macOS draws the traffic lights: the
 * window's trafficLightPosition (main/window.ts), three 12px circles 8px apart.
 */
export const TRAFFIC_LIGHTS = { x: 14, y: 13 }

/**
 * For launchQclod: the Mac's look on a machine that is not a Mac, through the
 * app's own seam (QCLOD_LOOK_PLATFORM) — the window is told it is on a Mac
 * before React starts, so TitleBar, key labels and CSS are all a Mac's, not
 * only the attribute. On a real Mac: nothing to change.
 *   launchQclod({ ...macLook() }); await asMac(win, process.platform !== 'darwin')
 */
export function macLook(): { look?: 'darwin' } {
  return process.platform === 'darwin' ? {} : { look: 'darwin' }
}

/**
 * Marks the traffic lights' place with three circles, so the checks below can
 * measure against it. `imitate`: on a machine that is not a Mac, also make the
 * page a Mac's — data-platform="darwin" on <html> and none of our own window
 * buttons, as TitleBar renders there. On a real Mac the circles are invisible.
 * A window launched with macLook() is a Mac's already; `imitate` then only
 * draws the circles (the attribute and the hidden buttons change nothing).
 */
export async function asMac(win: Page, imitate: boolean): Promise<void> {
  await win.evaluate(
    ({ imitate, at }) => {
      if (imitate) {
        document.documentElement.dataset['platform'] = 'darwin'
        const style = document.createElement('style')
        style.textContent = '[data-testid^="window-"]{display:none!important}'
        document.head.appendChild(style)
      }
      const lights = document.createElement('div')
      lights.dataset['testid'] = 'fake-traffic-lights'
      lights.style.cssText = `position:fixed;left:${at.x}px;top:${at.y}px;display:flex;gap:8px;z-index:99999;pointer-events:none;opacity:${imitate ? 1 : 0}`
      for (const c of ['#ff5f57', '#febc2e', '#28c840']) {
        const dot = document.createElement('span')
        dot.style.cssText = `width:12px;height:12px;border-radius:50%;background:${c}`
        lights.appendChild(dot)
      }
      document.body.appendChild(lights)
    },
    { imitate, at: TRAFFIC_LIGHTS }
  )
}

/**
 * What is wrong with the title bar and the panes' headers, in words: a child
 * running into another one or out of its row, a label cut with no ellipsis,
 * anything under the traffic lights, the lights off the bar's middle.
 */
export async function barProblems(win: Page): Promise<string[]> {
  return win.evaluate(() => {
    type Box = { name: string; x: number; w: number; h: number }
    const out: string[] = []
    const boxes = (row: Element): Box[] =>
      [...row.children]
        .filter((el) => getComputedStyle(el).position !== 'absolute' || el.classList.contains('title-bar-title'))
        .map((el) => {
          const r = el.getBoundingClientRect()
          const name = (el.getAttribute('data-testid') ?? el.className.toString()) || el.tagName
          return { name, x: r.left, w: r.width, h: r.height }
        })
        .filter((b) => b.w > 0 && b.h > 0 && !/spacer|-gap/.test(b.name))
    for (const row of document.querySelectorAll('.title-bar, .chat-header')) {
      const rr = row.getBoundingClientRect()
      const bs = boxes(row)
      for (const b of bs) {
        if (b.x < rr.left - 0.5 || b.x + b.w > rr.right + 0.5) out.push(`${b.name} leaves ${row.className}`)
      }
      for (let i = 0; i < bs.length; i++)
        for (let j = i + 1; j < bs.length; j++) {
          const a = bs[i]!
          const b = bs[j]!
          if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5) out.push(`${a.name} × ${b.name} in ${row.className}`)
        }
      for (const el of row.querySelectorAll('*')) {
        const he = el as HTMLElement
        const cs = getComputedStyle(he)
        // A flex box ignores text-overflow for its own text: there the cut has no ellipsis either.
        const ellipsis = cs.textOverflow === 'ellipsis' && !cs.display.includes('flex')
        if (he.offsetWidth > 0 && he.scrollWidth > he.clientWidth + 1 && !ellipsis && cs.overflow !== 'visible')
          out.push(`${he.className || he.tagName} clipped in ${row.className}`)
      }
    }
    const lights = document.querySelector('[data-testid="fake-traffic-lights"]')!.getBoundingClientRect()
    const bar = document.querySelector('.title-bar')!
    for (const el of bar.querySelectorAll('button, img, span, .title-bar-title')) {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.left < lights.right + 6 && r.top < lights.bottom) out.push(`${el.className} under the traffic lights`)
    }
    const br = bar.getBoundingClientRect()
    const mid = (lights.top + lights.bottom) / 2
    if (Math.abs(mid - (br.top + br.height / 2)) > 1.5) out.push(`lights mid ${mid} vs bar mid ${br.top + br.height / 2}`)
    return out
  })
}
