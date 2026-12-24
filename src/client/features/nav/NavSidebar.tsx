import { useMemo } from 'react'
import { ChevronsDown, ChevronsUp, PanelLeftClose } from 'lucide-react'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, clampSidebarWidth } from './nav-app-support'
import { NavSidebarTree } from './NavSidebarTree'
import { useNavApp } from './NavAppContext'

export function NavSidebar() {
  const {
    sidebarHidden, setSidebarHidden, sidebarWidth, setSidebarWidth, handleSidebarResizeKey,
    sidebarResizeRef, openCategoryMenu, categories, expanded, setExpanded,
  } = useNavApp()
  const expandableRoots = useMemo(
    () => categories.filter((category) => !category.parentId && categories.some((item) => item.parentId === category.id)),
    [categories],
  )
  if (sidebarHidden) return null
  const allRootsExpanded = expandableRoots.length > 0 && expandableRoots.every((category) => expanded.has(category.id))
  return (
    <>
      <aside style={{ width: sidebarWidth }} onContextMenu={(event) => { if (event.target === event.currentTarget) openCategoryMenu(event, null) }} className="hidden shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] md:block">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-[length:var(--text-10-5)] font-semibold uppercase tracking-wide text-[var(--text-quaternary)]">{t('nav.categories')}</span>
          <div className="flex items-center gap-0.5">
            {expandableRoots.length > 0 && (
              <IconButton
                label={allRootsExpanded ? t('nav.collapse_all') : t('nav.expand_all')}
                size="sm"
                onClick={() => setExpanded(allRootsExpanded ? new Set() : new Set(expandableRoots.map((category) => category.id)))}
              >
                {allRootsExpanded ? <ChevronsUp size={13} /> : <ChevronsDown size={13} />}
              </IconButton>
            )}
            <IconButton label={t('nav.collapse_sidebar')} size="sm" onClick={() => setSidebarHidden(true)}><PanelLeftClose size={13} /></IconButton>
          </div>
        </div>
        <NavSidebarTree />
      </aside>
      <div
        role="separator"
        aria-label={t('nav.sidebar.resize')}
        aria-orientation="vertical"
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
        onKeyDown={handleSidebarResizeKey}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          sidebarResizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth }
        }}
        onPointerMove={(event) => {
          const resize = sidebarResizeRef.current
          if (!resize || resize.pointerId !== event.pointerId) return
          setSidebarWidth(clampSidebarWidth(resize.startWidth + event.clientX - resize.startX))
        }}
        onPointerUp={(event) => {
          if (sidebarResizeRef.current?.pointerId !== event.pointerId) return
          sidebarResizeRef.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onPointerCancel={() => { sidebarResizeRef.current = null }}
        className="group hidden w-2 shrink-0 cursor-col-resize touch-none items-center justify-center bg-[var(--bg-sunken)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] md:flex"
      >
        <span className="h-full w-px bg-[var(--border-subtle)] group-hover:bg-[var(--accent)]" aria-hidden="true" />
      </div>
    </>
  )
}