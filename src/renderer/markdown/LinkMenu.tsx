import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, Copy, ExternalLink, type LucideIcon } from 'lucide-react'
import type { LinkPlace } from '../../shared/webLinks'
import '../paths/Paths.css'

/** Keeps the menu inside the window: it opens at the pointer, or flips back. */
const EDGE = 8

/** What the menu of a web link offers: the place for this one link, whatever the setting, or its address. */
export const LINK_MENU_ITEMS: ReadonlyArray<{ id: LinkPlace | 'copy'; label: string; Icon: LucideIcon }> = [
  { id: 'inside', label: 'Открыть в Qclod', Icon: AppWindow },
  { id: 'browser', label: 'Открыть в браузере', Icon: ExternalLink },
  { id: 'copy', label: 'Скопировать ссылку', Icon: Copy }
]

/**
 * 1.1.0: a web link's own menu, at the pointer (the path menu is for files).
 * Arrows move, Enter picks, Esc closes; a click elsewhere closes it too.
 */
export function LinkMenu({
  url,
  x,
  y,
  onClose
}: {
  url: string
  x: number
  y: number
  onClose: () => void
}): JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const rows = useRef<Array<HTMLButtonElement | null>>([])
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState({ left: x, top: y })
  const close = useRef(onClose)
  close.current = onClose

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    setPlace({
      left: x + width + EDGE > window.innerWidth ? Math.max(EDGE, x - width) : x,
      top: y + height + EDGE > window.innerHeight ? Math.max(EDGE, y - height) : y
    })
  }, [x, y])

  useEffect(() => {
    rows.current[active]?.focus({ preventScroll: true })
  }, [active])

  useEffect(() => {
    const outside = (e: Event): void => {
      if (!box.current?.contains(e.target as Node)) close.current()
    }
    const away = (): void => close.current()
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

  const choose = (id: LinkPlace | 'copy'): void => {
    const done = id === 'copy' ? navigator.clipboard.writeText(url) : window.qclod.openLink(url, id)
    void done.catch(() => undefined).finally(() => close.current())
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    // The menu's keys are its own: nothing behind it reacts to them.
    e.stopPropagation()
    const last = LINK_MENU_ITEMS.length - 1
    if (e.key === 'ArrowDown') setActive((i) => (i >= last ? 0 : i + 1))
    else if (e.key === 'ArrowUp') setActive((i) => (i <= 0 ? last : i - 1))
    else if (e.key === 'Escape' || e.key === 'Tab') onClose()
    else return
    e.preventDefault()
  }

  return createPortal(
    <div
      ref={box}
      className="path-menu ring-host"
      data-testid="link-menu"
      role="menu"
      aria-label={url}
      style={{ left: place.left, top: place.top }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {LINK_MENU_ITEMS.map((item, i) => (
        <button
          key={item.id}
          ref={(el) => {
            rows.current[i] = el
          }}
          type="button"
          role="menuitem"
          tabIndex={i === active ? 0 : -1}
          className={`path-menu-item ring-on-parent${i === active ? ' is-active' : ''}`}
          data-testid={`link-menu-${item.id}`}
          title={item.label}
          onMouseEnter={() => setActive(i)}
          onClick={(e) => {
            e.stopPropagation()
            choose(item.id)
          }}
        >
          <item.Icon size={14} aria-hidden="true" />
          <span>{item.label}</span>
        </button>
      ))}
    </div>,
    document.body
  )
}
