import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode, WheelEvent } from 'react'
import { ArrowDown } from 'lucide-react'
import { StickyOpenProvider } from '../chat/stickyOpen'
import type { RibbonItem as Item } from '../../shared/types'
import type { CardAnswers } from '../chat/cardAnswers'
import { childrenByParent } from '../chat/children'
import { groupRows } from '../chat/groupRows'
import { isPinnedCard, isStaleQuestion } from '../chat/openCards'
import { RibbonRow } from './RibbonItem'
import './Ribbon.css'

interface Props {
  items: Item[]
  /** The tab's folder, for the tool cards. */
  cwd: string
  tabId: string
  /** How the cards in the ribbon answer the agent. */
  answers: CardAnswers
  /** Drawn over the ribbon while the conversation has nothing in it. */
  whenEmpty?: ReactNode
}

/**
 * How much is drawn beyond the viewport. Enough that a flick of the wheel
 * never shows a blank band, small enough that a ten-thousand-item session
 * costs the same as a ten-item one.
 */
const OVERSCAN = 600

/** Before a row is measured, this is what the window maths assumes it costs. */
const ASSUMED_ROW_HEIGHT = 44

/**
 * The conversation, one stream top to bottom.
 *
 * Virtualised by hand rather than with a library: rows here vary in height and
 * grow while they stream, which is exactly the case fixed-size virtualisers
 * get wrong, and the measuring loop below is smaller than the adapter a
 * general library would need.
 */
export function Ribbon({
  items,
  cwd,
  tabId,
  answers,
  whenEmpty
}: Props): JSX.Element {
  const viewport = useRef<HTMLDivElement | null>(null)
  const heights = useRef(new Map<string, number>())
  /** Which foldable rows are open: kept here, so a row drawn again is as the person left it. */
  const openRows = useRef(new Map<string, boolean>())
  const [, forceRender] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(600)
  /**
   * Following the bottom is the default. The person scrolling up — the wheel,
   * a key, the scroll bar, by any amount — turns it off at once, before the
   * next change can pull the view back down; back at the bottom it is on again.
   */
  const follow = useRef(true)
  /** The same, for drawing «↓ К новым». */
  const [following, setFollowing] = useState(true)
  /**
   * Not following: the row the person reads and how far below the top of the
   * view it starts. Whatever changes above it — a row measured for the first
   * time, a run of calls folded into one — the view is moved so that it stays
   * where it was. The browser's own anchoring is off (Ribbon.css): it does not
   * know rows that are spacers one moment and DOM the next.
   */
  const anchor = useRef<{ id: string; delta: number } | null>(null)
  /** Where Qclod itself last put the view: its own scroll is not the person's. */
  const ours = useRef<number | null>(null)
  const lastTop = useRef(0)

  // Only top-level items are rows; a subagent's own calls live inside its card.
  // Both come from one pass over the ribbon per change, not one per card.
  // A card in the pinned strip is not a row; runs of one kind of call are one.
  const topLevel = useMemo(() => items.filter((item) => item.parentId === undefined), [items])
  const rows = useMemo(() => groupRows(topLevel, (item) => isPinnedCard(item, items)), [topLevel, items])
  const stale = useMemo(
    () => new Set(items.filter((item) => isStaleQuestion(item, items)).map((item) => item.id)),
    [items]
  )
  const byParent = useMemo(() => childrenByParent(items), [items])
  /** How many top-level items there were when the person left the bottom: the rest are new. */
  const seen = useRef(0)
  const topCount = useRef(0)
  topCount.current = topLevel.length

  const offsets: number[] = []
  let total = 0
  for (const row of rows) {
    offsets.push(total)
    total += heights.current.get(row.id) ?? ASSUMED_ROW_HEIGHT
  }

  let first = 0
  while (first < rows.length && offsets[first]! + (heights.current.get(rows[first]!.id) ?? ASSUMED_ROW_HEIGHT) < scrollTop - OVERSCAN) {
    first++
  }
  let last = first
  while (last < rows.length && offsets[last]! < scrollTop + viewportHeight + OVERSCAN) last++

  const visible = rows.slice(first, last)
  const padTop = offsets[first] ?? 0
  // Everything from the first row not drawn to the end; past the last row, nothing.
  const padBottom = total - (offsets[last] ?? total)

  const measure = useCallback((id: string, height: number) => {
    const known = heights.current.get(id)
    if (known !== undefined && Math.abs(known - height) < 1) return
    heights.current.set(id, height)
    forceRender((n) => n + 1)
  }, [])

  const setFollow = useCallback((on: boolean): void => {
    if (follow.current === on) return
    follow.current = on
    if (!on) seen.current = topCount.current
    else anchor.current = null
    setFollowing(on)
  }, [])

  /**
   * The drawn rows' heights, read now. The window below is cut by the scroll
   * position and the heights together: a position moved while a row's new
   * height is still on its way from the observer (a card just opened, the view
   * following its foot) would count that row as far above the view and drop it
   * from the DOM — its state with it, the card shut again.
   */
  const measureDrawn = useCallback((el: HTMLDivElement): void => {
    let changed = false
    for (const row of el.querySelectorAll<HTMLElement>(':scope > [data-row]')) {
      const id = row.dataset['row']!
      const height = row.getBoundingClientRect().height
      const known = heights.current.get(id)
      if (known !== undefined && Math.abs(known - height) < 1) continue
      heights.current.set(id, height)
      changed = true
    }
    if (changed) forceRender((n) => n + 1)
  }, [])

  /** The view put at `top` by Qclod: remembered, so its scroll event is not read as the person's. */
  const place = useCallback((el: HTMLDivElement, top: number): void => {
    measureDrawn(el)
    const before = el.scrollTop
    el.scrollTop = top
    if (el.scrollTop !== before) ours.current = el.scrollTop
    lastTop.current = el.scrollTop
    setScrollTop(el.scrollTop)
  }, [measureDrawn])

  /** The first row whose foot is below the top of the view, and where it starts. */
  const takeAnchor = useCallback((el: HTMLDivElement): void => {
    const top = el.getBoundingClientRect().top
    for (const row of el.querySelectorAll<HTMLElement>('[data-row]')) {
      const box = row.getBoundingClientRect()
      if (box.bottom > top + 1) {
        anchor.current = { id: row.dataset['row']!, delta: box.top - top }
        return
      }
    }
    anchor.current = null
  }, [])

  const onScroll = useCallback((): void => {
    const el = viewport.current
    if (!el) return
    const top = el.scrollTop
    const own = ours.current !== null && Math.abs(top - ours.current) < 1
    ours.current = null
    if (!own) {
      const gap = el.scrollHeight - el.clientHeight - top
      // At the very bottom it follows, whoever put it there (a ribbon that got shorter, too).
      if (gap < 4) setFollow(true)
      else if (top < lastTop.current - 1) setFollow(false)
      else if (top > lastTop.current && gap < 40) setFollow(true)
    }
    lastTop.current = top
    measureDrawn(el)
    setScrollTop(top)
    if (!follow.current) takeAnchor(el)
  }, [measureDrawn, setFollow, takeAnchor])

  /** The person's own move up, seen before the scroll it makes. */
  const onWheel = useCallback(
    (e: WheelEvent<HTMLDivElement>): void => {
      if (e.deltaY >= 0) return
      // A block with its own scroll (a long output) takes the wheel first: the ribbon does not move.
      for (let node = e.target as HTMLElement | null; node && node !== viewport.current; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowY
        if ((overflow === 'auto' || overflow === 'scroll') && node.scrollTop > 0) return
      }
      setFollow(false)
    },
    [setFollow]
  )
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>): void => {
      // The arrows in a card's own field move its caret, not the ribbon.
      if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return
      if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') setFollow(false)
    },
    [setFollow]
  )
  /** A press on the scroll bar: dragging it up is the person's too. */
  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>): void => {
      const el = viewport.current
      if (el && e.target === el && e.nativeEvent.offsetX > el.clientWidth) setFollow(false)
    },
    [setFollow]
  )

  useEffect(() => {
    const el = viewport.current
    if (!el) return
    // The view's own box changes too when the dock under it grows (--dock-h is
    // its padding): following, the last line stays above the dock.
    const observer = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight)
      if (follow.current) place(el, el.scrollHeight)
    })
    observer.observe(el)
    setViewportHeight(el.clientHeight)
    return () => observer.disconnect()
  }, [place])

  // A tab opens at the end of its conversation, which is where the work is.
  // The component is keyed by tab, so this runs once per tab rather than
  // carrying the previous tab's position into the new one.
  useLayoutEffect(() => {
    const el = viewport.current
    if (el) place(el, el.scrollHeight)
  }, [place])

  // After every change, before it is painted: following — to the bottom;
  // reading — the row being read back where it was, whatever moved above it.
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    if (follow.current) {
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop
      // The view is above where Qclod last saw it, and not at the bottom: someone
      // moved it up and the scroll event that says so has not come yet. A render
      // in between (a row just measured) must not carry the view back down.
      if (gap >= 4 && el.scrollTop < lastTop.current - 1) {
        setFollow(false)
        takeAnchor(el)
        return
      }
      if (gap >= 1) place(el, el.scrollHeight)
      return
    }
    const a = anchor.current
    if (!a) return
    const row = el.querySelector<HTMLElement>(`[data-row="${CSS.escape(a.id)}"]`)
    if (!row) return
    const shift = row.getBoundingClientRect().top - el.getBoundingClientRect().top - a.delta
    if (Math.abs(shift) >= 1) place(el, el.scrollTop + shift)
  })

  const jumpToNew = useCallback((): void => {
    const el = viewport.current
    if (!el) return
    setFollow(true)
    place(el, el.scrollHeight)
  }, [place, setFollow])

  const fresh = following ? 0 : Math.max(0, topLevel.length - seen.current)

  return (
    <StickyOpenProvider value={openRows.current}>
    <div className="ribbon-wrap">
      <div
        className="ribbon"
        data-testid="ribbon"
        ref={viewport}
        onScroll={onScroll}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
      >
        <div style={{ height: padTop }} aria-hidden />
        {visible.map((row) => (
          <RibbonRow
            key={row.id}
            item={row.kind === 'item' ? row.item : row.items[0]!}
            {...(row.kind === 'toolGroup' ? { group: row } : {})}
            stale={row.kind === 'item' && stale.has(row.item.id)}
            byParent={byParent}
            cwd={cwd}
            tabId={tabId}
            onMeasure={measure}
            answers={answers}
          />
        ))}
        <div style={{ height: padBottom }} aria-hidden />
      </div>
      {!following && rows.length > 0 && (
        <button
          type="button"
          className="ribbon-jump"
          data-testid="ribbon-jump"
          data-count={fresh}
          title="К последним сообщениям"
          onClick={jumpToNew}
        >
          <ArrowDown size={14} aria-hidden="true" />
          <span>К новым</span>
          {fresh > 0 && <span className="ribbon-jump-count">{fresh}</span>}
        </button>
      )}
      {rows.length === 0 && whenEmpty}
    </div>
    </StickyOpenProvider>
  )
}
