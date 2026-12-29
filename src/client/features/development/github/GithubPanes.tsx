import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '../../../lib/cn'
import { useResizeObserver } from '../../../lib/hooks'
import { Drawer } from '../../../components/overlay'
import { Resizer, SplitResizer } from "@/features/shell/Resizer"
import { loadLayoutPrefs, saveLayoutPrefs, type GithubLayoutPrefs } from './prefs'

const WIDE_MIN_WIDTH = 1280
const TWO_PANE_MIN_WIDTH = 1024
const MIN_DETAIL_RATIO = 0.3
const MAX_DETAIL_RATIO = 0.7

export interface ListPaneControls {
  toggleSidebar: () => void
  toggleDetail: () => void
  detailDisabled: boolean
}

export interface SidebarPaneControls {
  closeSidebar: () => void
}

export interface GithubPanesProps {
  title: string
  detailTitle?: string
  sidebar: ReactNode | ((controls: SidebarPaneControls) => ReactNode)
  sidebarHeader?: ReactNode
  sidebarFooter?: ReactNode
  list: ReactNode | ((controls: ListPaneControls) => ReactNode)
  detail: ReactNode
  detailDisabled?: boolean
  detailKey?: string | null
  autoHideDetail?: boolean
  active?: boolean
}

export function GithubPanes({
  title,
  detailTitle,
  sidebar,
  sidebarHeader,
  sidebarFooter,
  list,
  detail,
  detailDisabled = false,
  detailKey = null,
  autoHideDetail = false,
  active = true,
}: GithubPanesProps) {
  const [containerWidth, setContainerWidth] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  useResizeObserver(containerRef, (rect) => {
    if (rect.width > 0) setContainerWidth(rect.width)
  })
  useLayoutEffect(() => {
    const rect = containerRef.current?.getBoundingClientRect()
    const width = rect?.width || window.innerWidth
    if (width) setContainerWidth(width)
  }, [])
  const wide = containerWidth >= WIDE_MIN_WIDTH
  const twoPane = containerWidth >= TWO_PANE_MIN_WIDTH
  const [initial] = useState(loadLayoutPrefs)
  const [sidebarWidth, setSidebarWidth] = useState(() => Math.min(300, Math.max(200, initial.sidebarWidth)))
  const [sidebarHidden, setSidebarHidden] = useState(false)
  const [detailRatio, setDetailRatio] = useState(() => Math.min(MAX_DETAIL_RATIO, Math.max(MIN_DETAIL_RATIO, initial.detailRatio)))
  const [sidebarDrawer, setSidebarDrawer] = useState(false)
  const [detailDrawer, setDetailDrawer] = useState(false)
  const [detailHidden, setDetailHidden] = useState(() => autoHideDetail && !detailKey)
  const splitRef = useRef<HTMLDivElement>(null)
  const pendingLayout = useRef<Partial<GithubLayoutPrefs>>({})
  const layoutTimer = useRef<number | null>(null)

  const scheduleLayoutSave = (patch: Partial<GithubLayoutPrefs>): void => {
    pendingLayout.current = { ...pendingLayout.current, ...patch }
    if (layoutTimer.current !== null) window.clearTimeout(layoutTimer.current)
    layoutTimer.current = window.setTimeout(() => {
      layoutTimer.current = null
      const pending = pendingLayout.current
      pendingLayout.current = {}
      saveLayoutPrefs(pending)
    }, 200)
  }

  useEffect(() => () => {
    if (layoutTimer.current !== null) window.clearTimeout(layoutTimer.current)
    if (Object.keys(pendingLayout.current).length > 0) saveLayoutPrefs(pendingLayout.current)
  }, [])

  const toggleSidebar = () => {
    if (wide) {
      setSidebarHidden((value) => !value)
      return
    }
    setSidebarDrawer(true)
  }

  const toggleDetail = () => {
    if (twoPane) {
      setDetailHidden((value) => !value)
      return
    }
    setDetailDrawer(true)
  }

  useEffect(() => {
    if (detailKey) setDetailHidden(false)
    else if (autoHideDetail) setDetailHidden(true)
  }, [detailKey, autoHideDetail])

  useEffect(() => {
    if (!active) {
      setSidebarDrawer(false)
      setDetailDrawer(false)
    }
  }, [active])

  useEffect(() => {
    if (!detailKey) setDetailDrawer(false)
    else if (!twoPane) setDetailDrawer(true)
  }, [detailKey, twoPane])

  const controls: ListPaneControls = {
    toggleSidebar,
    toggleDetail,
    detailDisabled: detailDisabled && detailHidden && !detailDrawer,
  }
  const listContent = typeof list === 'function' ? list(controls) : list
  const sidebarContent = typeof sidebar === 'function' ? sidebar({ closeSidebar: () => setSidebarDrawer(false) }) : sidebar

  const tabsBar = sidebarHeader ? <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2" data-testid="github-module-tabs">{sidebarHeader}</div> : null

  const sidebarColumn = (
    <div className="flex h-full min-h-0 flex-col">
      {tabsBar}
      <div className="min-h-0 flex-1 overflow-hidden">{sidebarContent}</div>
      {sidebarFooter && <div className="shrink-0 border-t border-[var(--border-subtle)]">{sidebarFooter}</div>}
    </div>
  )

  if (!twoPane) {
    return (
      <div ref={containerRef} className="flex h-full min-h-0 flex-col" data-testid="github-panes-compact">
        {tabsBar}
        <div className="min-h-0 flex-1 overflow-hidden">{listContent}</div>
        <Drawer open={sidebarDrawer} onClose={() => setSidebarDrawer(false)} side="left" width={300} title={title}>
          {sidebarColumn}
        </Drawer>
        <Drawer
          open={detailDrawer}
          onClose={() => setDetailDrawer(false)}
          side="right"
          width={520}
          title={detailTitle ?? title}
          bodyClassName="overflow-hidden"
        >
          <div className="h-full min-h-0 overflow-hidden">{detail}</div>
        </Drawer>
      </div>
    )
  }

  if (!wide) {
    return (
      <div ref={containerRef} className="flex h-full min-h-0 flex-col" data-testid="github-panes-two">
        {tabsBar}
        <div ref={splitRef} className="flex min-h-0 flex-1 overflow-hidden">
          <div className="min-w-[280px] flex-1 overflow-hidden" style={detailHidden ? undefined : { flexBasis: `${(1 - detailRatio) * 100}%` }}>
            {listContent}
          </div>
          {!detailHidden && (
            <>
              <SplitResizer
                label={title}
                containerRef={splitRef}
                ratio={detailRatio}
                min={MIN_DETAIL_RATIO}
                max={MAX_DETAIL_RATIO}
                onChange={(next) => {
                  setDetailRatio(next)
                  scheduleLayoutSave({ detailRatio: next })
                }}
                onReset={() => {
                  setDetailRatio(0.5)
                  scheduleLayoutSave({ detailRatio: 0.5 })
                }}
              />
              <div className="min-w-[280px] flex-1 overflow-hidden" style={{ flexBasis: `${detailRatio * 100}%` }}>
                {detail}
              </div>
            </>
          )}
        </div>
        <Drawer open={sidebarDrawer} onClose={() => setSidebarDrawer(false)} side="left" width={300} title={title}>
          {sidebarColumn}
        </Drawer>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col" data-testid="github-panes-wide">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!sidebarHidden && (
          <>
            <div className="shrink-0 overflow-hidden" style={{ width: sidebarWidth }}>
              {sidebarColumn}
            </div>
            <Resizer
              label={title}
              value={sidebarWidth}
              min={200}
              max={300}
              onChange={(next) => {
                setSidebarWidth(next)
                scheduleLayoutSave({ sidebarWidth: next })
              }}
              onReset={() => {
                setSidebarWidth(240)
                scheduleLayoutSave({ sidebarWidth: 240 })
              }}
            />
          </>
        )}
        <div ref={splitRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className={cn('min-w-[280px] overflow-hidden', 'flex-1')} style={detailHidden ? undefined : { flexBasis: `${(1 - detailRatio) * 100}%` }}>
            {listContent}
          </div>
          {!detailHidden && (
            <>
              <SplitResizer
                label={title}
                containerRef={splitRef}
                ratio={detailRatio}
                min={MIN_DETAIL_RATIO}
                max={MAX_DETAIL_RATIO}
                onChange={(next) => {
                  setDetailRatio(next)
                  scheduleLayoutSave({ detailRatio: next })
                }}
                onReset={() => {
                  setDetailRatio(0.5)
                  scheduleLayoutSave({ detailRatio: 0.5 })
                }}
              />
              <div className="min-w-[280px] overflow-hidden" style={{ flexBasis: `${detailRatio * 100}%` }}>
                {detail}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
