import type { PaletteItem, PaletteProvider } from './types'
import { points, ranked } from './rank'

/**
 * Учётки: «Новый чат с учёткой «…»» — a chat in the active chat's folder under
 * that account. Only with more than one account; in the mixed list only once
 * something is typed, like the servers.
 */
export const accountsProvider: PaletteProvider = {
  section: 'accounts',
  title: 'Учётки',
  items(query, ctx, alone = false) {
    const accounts = ctx.accounts ?? []
    const open = ctx.run.newChatWithAccount
    if (accounts.length < 2 || !open || (query === '' && !alone)) return []
    const rows = accounts.map((a) => ({
      name: a.name,
      row: {
        key: `account:${a.id}`,
        section: 'accounts',
        title: `Новый чат с учёткой «${a.name}»`,
        ...(a.email ? { hint: a.email } : {}),
        run: () => open(a.id)
      } satisfies PaletteItem
    }))
    if (query === '') return rows.map((r) => r.row)
    return ranked(rows, (r) => {
      const byTitle = points(r.row.title, query)
      const byName = points(r.name, query)
      return byTitle === null ? byName : byName === null ? byTitle : Math.max(byTitle, byName)
    }).map((r) => r.row)
  }
}
