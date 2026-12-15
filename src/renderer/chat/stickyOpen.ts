import { createContext, useCallback, useContext, useState } from 'react'

/**
 * Whether a foldable row is open, kept outside the row. The ribbon draws only
 * the rows in view: one that scrolls out is taken from the DOM, and a state of
 * its own would go with it — the card the person opened shut when they come
 * back. One store per ribbon (it is keyed by tab), so ids do not meet across chats.
 */
const StickyOpen = createContext<Map<string, boolean> | null>(null)

export const StickyOpenProvider = StickyOpen.Provider

/** Like useState(initial), but what was set last under `key` is what a remounted row starts with. */
export function useStickyOpen(key: string, initial: boolean): [boolean, (open: boolean) => void] {
  const store = useContext(StickyOpen)
  const [open, setLocal] = useState(() => store?.get(key) ?? initial)
  const setOpen = useCallback(
    (next: boolean): void => {
      store?.set(key, next)
      setLocal(next)
    },
    [store, key]
  )
  return [open, setOpen]
}
