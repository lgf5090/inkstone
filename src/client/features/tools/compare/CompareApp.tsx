/**
 * The compare tool's shell.
 *
 * One screen per job — text, files, folders, images, saved projects, the statistics and the
 * keyboard map — with the same navigation shape the other toolbox modules use. The active screen
 * is mirrored into `?view=` so a bookmark or a shared link reopens the same workspace.
 */
import { useEffect } from 'react'
import { useToolsStore } from '../store'
import { TextCompareView } from './text/TextCompareView'
import { FileCompareView } from './files/FileCompareView'
import { DirectoryCompareView } from './folders/DirectoryCompareView'
import { ImageCompareView } from './images/ImageCompareView'
import { ProjectsView } from './projects/ProjectsView'
import { StatsView } from './stats/StatsView'
import { ShortcutsView } from './shortcuts/ShortcutsView'

const VIEWS = ['text', 'files', 'folders', 'images', 'projects', 'stats', 'shortcuts'] as const
type CompareViewId = (typeof VIEWS)[number]

function isViewId(value: string | null): value is CompareViewId {
  return value !== null && (VIEWS as readonly string[]).includes(value)
}

export function CompareApp() {
  const view = useToolsStore((s) => s.activeCompareView)
  const setView = useToolsStore((s) => s.setActiveCompareView)

  useEffect(() => {
    const requested = new URLSearchParams(location.search).get('view')
    if (isViewId(requested)) setView(requested)
  }, [setView])

  useEffect(() => {
    const url = new URL(location.href)
    if (url.searchParams.get('view') === view) return
    url.searchParams.set('view', view)
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }, [view])

  return (
    <div data-testid="compare-app-root" className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]">
      {view === 'text' && <TextCompareView onShowShortcuts={() => setView('shortcuts')} />}
      {view === 'files' && <FileCompareView onOpenText={() => setView('text')} onOpenImage={() => setView('images')} />}
      {view === 'folders' && <DirectoryCompareView onOpenText={() => setView('text')} onOpenImage={() => setView('images')} />}
      {view === 'images' && <ImageCompareView />}
      {view === 'projects' && <ProjectsView onOpenText={() => setView('text')} />}
      {view === 'stats' && <StatsView />}
      {view === 'shortcuts' && <ShortcutsView />}
    </div>
  )
}