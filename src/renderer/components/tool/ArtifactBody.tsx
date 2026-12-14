import { useState } from 'react'
import type { ArtifactView } from '../../../shared/artifactView'
import { LinkMenu } from '../../markdown/LinkMenu'
import './ArtifactBody.css'

/** The place «Открыть» takes a link to: Qclod's «Просмотр», whatever the setting — the browser is in the link's menu. */
const openInside = (url: string): void => void window.qclod.openLink(url, 'inside').catch(() => undefined)

/** An address as a link: a click opens it in «Просмотр», the right button gives the choice. */
function ArtifactLink({ url, children }: { url: string; children?: React.ReactNode }): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  return (
    <>
      <a
        className="md-link tool-wrap"
        data-testid="artifact-link"
        href={url}
        onClick={(e) => {
          e.preventDefault()
          openInside(url)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        {children ?? url}
      </a>
      {menu && <LinkMenu url={url} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  )
}

function OpenButton({ url }: { url: string }): JSX.Element {
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      data-testid="artifact-open"
      title="Открыть в окне «Просмотр» (через VPN, если он включён)"
      onClick={() => openInside(url)}
    >
      Открыть
    </button>
  )
}

/**
 * 1.1.0: the `Artifact` tool's opened card: what was published and its address
 * with «Открыть», or the list of artifacts, each a link.
 */
export function ArtifactBody({ view }: { view: ArtifactView }): JSX.Element {
  return (
    <>
      <dl className="tool-facts" data-testid="artifact-facts">
        {view.title && (
          <>
            <dt>Название</dt>
            <dd>{view.title}</dd>
          </>
        )}
        {view.version && (
          <>
            <dt>Версия</dt>
            <dd className="tool-mono">{view.version}</dd>
          </>
        )}
        {view.url && (
          <>
            <dt>Ссылка</dt>
            <dd className="artifact-row">
              <span className="tool-mono tool-wrap">
                <ArtifactLink url={view.url} />
              </span>
              <OpenButton url={view.url} />
            </dd>
          </>
        )}
        {view.path && (
          <>
            <dt>Файл</dt>
            <dd className="tool-mono tool-wrap">{view.path}</dd>
          </>
        )}
        {view.total !== undefined && (
          <>
            <dt>Всего</dt>
            <dd>{view.total}</dd>
          </>
        )}
      </dl>
      {view.items.length > 0 && (
        <ul className="tool-list" data-testid="artifact-list">
          {view.items.map((item, i) => (
            <li key={i} className="tool-result artifact-row">
              <span className="artifact-item">
                <ArtifactLink url={item.url}>{item.title}</ArtifactLink>
                {item.note && <span className="artifact-note">{item.note}</span>}
              </span>
              <OpenButton url={item.url} />
            </li>
          ))}
        </ul>
      )}
      {view.url === '' && view.items.length === 0 && <p className="tool-more">Артефактов нет</p>}
      {view.warnings.map((w, i) => (
        <p key={i} className="tool-more" data-testid="artifact-warning">
          {w}
        </p>
      ))}
    </>
  )
}
