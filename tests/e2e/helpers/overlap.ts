import type { Page } from '@playwright/test'

/**
 * Layout defects a person sees as «things run into each other»: within each
 * strip of chrome (the title bar, a pane's header, the status line, the
 * sidebar's foot, the composer), any two visible controls or words whose boxes
 * overlap, anything that sticks out of its strip, and any text cut off without
 * an ellipsis. Returns one line per defect, empty when the layout is clean.
 */
export async function layoutProblems(win: Page): Promise<string[]> {
  return win.evaluate(() => {
    const STRIPS = [
      '[data-testid="title-bar"]',
      '.chat-header',
      '[data-testid="status-line"]',
      '.vpn-row',
      '.composer',
      '.sidebar-top',
      '.panel-section'
    ]
    const out: string[] = []
    const name = (el: Element): string => {
      const id = el.getAttribute('data-testid')
      if (id) return id
      const cls = (el.getAttribute('class') ?? '').split(/\s+/)[0]
      const text = (el.textContent ?? '').trim().slice(0, 20)
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${text ? ` «${text}»` : ''}`
    }
    const visible = (el: Element): boolean => {
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false
      const r = el.getBoundingClientRect()
      return r.width > 0.5 && r.height > 0.5
    }
    for (const sel of STRIPS) {
      document.querySelectorAll(sel).forEach((strip, si) => {
        if (!visible(strip)) return
        const box = strip.getBoundingClientRect()
        // The things a person reads or presses: controls, and leaf elements with text.
        const items = [...strip.querySelectorAll('button, a, input, textarea, [role="button"], *')]
          .filter((el) => {
            if (!visible(el)) return false
            const control = el.matches('button, a, input, textarea, [role="button"]')
            const leafText = el.children.length === 0 && (el.textContent ?? '').trim().length > 0
            return (control || leafText) && !el.closest('[role="menu"], [role="listbox"], [role="dialog"], .tooltip')
          })
          // A control's own text is not a second thing.
          .filter((el, _i, all) => !all.some((o) => o !== el && o.matches('button, a, [role="button"]') && o.contains(el)))
        const where = `${sel}${si ? `#${si}` : ''}`
        for (const el of items) {
          const r = el.getBoundingClientRect()
          const pos = getComputedStyle(el).position
          if (pos !== 'absolute' && pos !== 'fixed' && (r.left < box.left - 1 || r.right > box.right + 1)) {
            out.push(`${where}: ${name(el)} выходит за край (${Math.round(r.left)}..${Math.round(r.right)} при ${Math.round(box.left)}..${Math.round(box.right)})`)
          }
          // Past the window's right edge, outside a row that scrolls on purpose (a split too narrow for its panes).
          const row = el.closest('.split-row')
          const scrollsOnPurpose = row !== null && row.scrollWidth > row.clientWidth + 1
          if (r.right > window.innerWidth + 1 && !scrollsOnPurpose) {
            out.push(`${where}: ${name(el)} за правым краем окна`)
          }
          const st = getComputedStyle(el)
          if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && st.textOverflow !== 'ellipsis' && st.overflow !== 'visible') {
            out.push(`${where}: ${name(el)} обрезан без многоточия`)
          }
        }
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i]!
            const b = items[j]!
            if (a.contains(b) || b.contains(a)) continue
            const ra = a.getBoundingClientRect()
            const rb = b.getBoundingClientRect()
            const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
            const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
            if (w > 2 && h > 2) out.push(`${where}: ${name(a)} наезжает на ${name(b)} (${Math.round(w)}×${Math.round(h)})`)
          }
        }
      })
    }
    // Layers that must not lie on each other: the welcome of an empty chat and the dock over the ribbon's foot.
    document.querySelectorAll('.empty-tab').forEach((welcome) => {
      const dock = welcome.closest('.chat-body')?.querySelector('[data-testid="composer-dock"]')
      if (!dock || !visible(welcome) || !visible(dock)) return
      const w = welcome.getBoundingClientRect()
      const d = dock.getBoundingClientRect()
      if (w.bottom > d.top + 2) out.push(`приветствие пустого чата уходит под поле ввода на ${Math.round(w.bottom - d.top)}px`)
    })
    // The page itself never scrolls sideways.
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) out.push('страница прокручивается вбок')
    return [...new Set(out)]
  })
}
