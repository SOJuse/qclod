import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './ContextMenu.css'

export interface ContextMenuItem {
  id: string
  label: string
  /** The keys that do the same, shown beside the label. */
  keys?: string
  /** Shown, but cannot be chosen now. */
  disabled?: boolean
  testId?: string
  run: () => void
}

/** Keeps the menu inside the window: it opens at the point, or flips back. */
const EDGE = 8

/**
 * A menu at a point of the window: a row's right click, or under its «…».
 * The same manners as the path menu (paths/PathMenu.tsx): the focus moves
 * between the rows, arrows walk them, Enter or Space picks, Esc and Tab close;
 * a press elsewhere, a scroll or the window losing focus closes it too.
 */
export function ContextMenu({
  label,
  items,
  x,
  y,
  testId = 'context-menu',
  onClose
}: {
  /** What the menu is of — its accessible name. */
  label: string
  items: ContextMenuItem[]
  x: number
  y: number
  testId?: string
  /** `refocus`: give the focus back to where the menu was opened from (the keyboard was in use). */
  onClose: (refocus: boolean) => void
}): JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const rows = useRef<Array<HTMLButtonElement | null>>([])
  const firstOpen = items.findIndex((item) => !item.disabled)
  const [active, setActive] = useState(Math.max(0, firstOpen))
  const [place, setPlace] = useState({ left: x, top: y })
  const close = useRef(onClose)
  close.current = onClose

  // Measured once it is on screen: what does not fit right or below opens the other way.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const left = x + width + EDGE > window.innerWidth ? Math.max(EDGE, x - width) : x
    const top = y + height + EDGE > window.innerHeight ? Math.max(EDGE, y - height) : y
    setPlace({ left, top })
  }, [x, y])

  useEffect(() => {
    rows.current[active]?.focus({ preventScroll: true })
  }, [active])

  useEffect(() => {
    const outside = (e: Event): void => {
      if (!box.current?.contains(e.target as Node)) close.current(false)
    }
    const away = (): void => close.current(false)
    document.addEventListener('mousedown', outside, true)
    document.addEventListener('wheel', outside, true)
    window.addEventListener('blur', away)
    window.addEventListener('resize', away)
    return () => {
      document.removeEventListener('mousedown', outside, true)
      document.removeEventListener('wheel', outside, true)
      window.removeEventListener('blur', away)
      window.removeEventListener('resize', away)
    }
  }, [])

  /** The next row that can be chosen, `step` rows on, around the ends. */
  const walk = (from: number, step: 1 | -1): number => {
    for (let n = 1; n <= items.length; n += 1) {
      const at = (from + step * n + items.length * n) % items.length
      if (!items[at]?.disabled) return at
    }
    return from
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    // The menu's keys are its own: nothing behind it reacts to them.
    e.stopPropagation()
    if (e.key === 'ArrowDown') setActive((i) => walk(i, 1))
    else if (e.key === 'ArrowUp') setActive((i) => walk(i, -1))
    else if (e.key === 'Home') setActive(walk(-1, 1))
    else if (e.key === 'End') setActive(walk(items.length, -1))
    else if (e.key === 'Escape' || e.key === 'Tab') onClose(true)
    // Enter and Space are the focused button's own: they click it.
    else return
    e.preventDefault()
  }

  return createPortal(
    <div
      ref={box}
      className="context-menu ring-host"
      data-testid={testId}
      role="menu"
      aria-label={label}
      style={{ left: place.left, top: place.top }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item, i) => (
        <button
          key={item.id}
          ref={(el) => {
            rows.current[i] = el
          }}
          type="button"
          role="menuitem"
          tabIndex={i === active ? 0 : -1}
          disabled={item.disabled}
          className={`context-menu-item ring-on-parent${i === active && !item.disabled ? ' is-active' : ''}`}
          data-testid={item.testId ?? 'context-menu-item'}
          data-id={item.id}
          title={item.label}
          onMouseEnter={() => {
            if (!item.disabled) setActive(i)
          }}
          onClick={(e) => {
            e.stopPropagation()
            // Closed first: what the item does may take the focus itself (a rename field).
            onClose(e.detail === 0)
            item.run()
          }}
        >
          <span className="context-menu-label">{item.label}</span>
          {item.keys && <kbd className="context-menu-keys">{item.keys}</kbd>}
        </button>
      ))}
    </div>,
    document.body
  )
}
