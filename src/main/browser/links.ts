// 1.1.0: one place a web link is opened from — the `openExternal`/`openLink` IPC and every window.open.
import { shell } from 'electron'
import { linkPlace, type LinkOpenMode, type LinkPlace } from '../../shared/webLinks'

export interface LinkOpenerDeps {
  /** The setting «Открывать ссылки», read at every link. */
  mode(): LinkOpenMode
  /** Qclod's «Просмотр». */
  inside(url: string): void
  /** The system browser. */
  browser(url: string): Promise<void>
}

/** Opens a link where it belongs; resolves with the place, or null for what is not a plain web address. */
export type LinkOpener = (url: unknown, force?: LinkPlace) => Promise<LinkPlace | null>

export function makeLinkOpener(deps: LinkOpenerDeps): LinkOpener {
  return async (url, force) => {
    const place = linkPlace(url, deps.mode(), force)
    if (place === null) return null
    if (place === 'inside') deps.inside(url as string)
    else await deps.browser(url as string)
    return place
  }
}

/** Until main has set its own (index.ts): everything to the browser, as before 1.1.0. */
let opener: LinkOpener = makeLinkOpener({
  mode: () => 'browser',
  inside: () => undefined,
  browser: (url) => shell.openExternal(url)
})

export function setLinkOpener(next: LinkOpener): void {
  opener = next
}

/** A web link from a window (an answer's link, a button, window.open): by the setting, or where `force` says. */
export function openWebLink(url: unknown, force?: LinkPlace): Promise<LinkPlace | null> {
  return opener(url, force)
}
