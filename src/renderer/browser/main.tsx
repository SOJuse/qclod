// 1.1.0: «Просмотр» — the toolbar page of Qclod's own window for a web page.
// The page itself is not here: main lays a view of its own under this bar (main/browser/viewer.ts).
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/geist-mono'
import '../styles/tokens.css'
import '../ui/controls.css'
import '../styles/browser.css'
import { BrowserToolbar } from './BrowserToolbar'

document.documentElement.dataset.platform = window.qclodBrowser.platform

const container = document.getElementById('root')
if (!container) throw new Error('root container missing')
createRoot(container).render(<BrowserToolbar />)
