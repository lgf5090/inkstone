import { lazy, type ReactElement } from 'react'
import { BarChart3, Calendar, CalendarRange, Clock, FolderOpen, LayoutDashboard, LayoutGrid, List, SquareKanban, Table, Target, type LucideIcon } from 'lucide-react'
import type { ProjectBoardBundle, ProjectCard, ProjectProperty, ProjectViewFields, ProjectViewPatch, ProjectViewType } from '@shared/project/model'

import { type ProjectCardBadges } from '@shared/project/badges'
import { projectGroupKeys, projectGroupLabel } from '@shared/project/view-eval'
import { t, useLocale } from '../../lib/i18n'

import { useProjectPeople } from './people-context'

export const KanbanView = lazy(() => import('./views/KanbanView').then((module) => ({ default: module.KanbanView })))
export const TableView = lazy(() => import('./views/TableView').then((module) => ({ default: module.TableView })))
export const GalleryView = lazy(() => import('./views/GalleryView').then((module) => ({ default: module.GalleryView })))
export const CalendarView = lazy(() => import('./views/CalendarView').then((module) => ({ default: module.CalendarView })))
export const ListView = lazy(() => import('./views/ListView').then((module) => ({ default: module.ListView })))
export const TimelineView = lazy(() => import('./views/TimelineView').then((module) => ({ default: module.TimelineView })))
export const GanttView = lazy(() => import('./views/GanttView').then((module) => ({ default: module.GanttView })))
export const ChartView = lazy(() => import('./views/ChartView').then((module) => ({ default: module.ChartView })))
export const DashboardView = lazy(() => import('./views/DashboardView').then((module) => ({ default: module.DashboardView })))
export const CollectionView = lazy(() => import('./views/CollectionView').then((module) => ({ default: module.CollectionView })))
export const SprintView = lazy(() => import('./views/SprintView').then((module) => ({ default: module.SprintView })))

export interface BoardViewsProps {
  bundle: ProjectBoardBundle
  canEdit: boolean
  onOpenCard: (id: string) => void
  onDeleteCard?: (id: string) => void
  onCreateView?: (type: ProjectViewType) => void
  onPatchView?: (viewId: string, patch: ProjectViewPatch) => Promise<void>
  onDeleteView?: (id: string) => void
  onDuplicateView?: (id: string) => void
  onActiveViewChange?: (id: string) => void
  onPatchCard?: (id: string, patch: Record<string, unknown>) => Promise<void>
  onPatchCardsBatch?: (patches: { id: string, patch: Record<string, unknown> }[]) => Promise<void>
  onDragCards?: (patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => Promise<void>
  onAddGroupOption?: (propertyId: string, value: string) => Promise<void>
  onRenameGroupOption?: (propertyId: string, optionId: string, value: string) => Promise<void>
  onSetGroupOptionColor?: (propertyId: string, optionId: string, color: string) => Promise<void>
  onCardCreated?: (card: ProjectCard) => void
  onRefresh?: () => Promise<void>
  /** A public reader has no session: the member-only reads and exports would answer 401, so they are not offered. */
  publicView?: boolean
  embedded?: boolean
  forcedViewId?: string
}


export const VIEW_LABEL: Record<string, Parameters<typeof t>[0]> = {
  board: 'project.view.board',
  table: 'project.view.table',
  gallery: 'project.view.gallery',
  calendar: 'project.view.calendar',
  list: 'project.view.list',
  timeline: 'project.view.timeline',
  gantt: 'project.view.gantt',
  chart: 'project.view.chart',
  dashboard: 'project.view.dashboard',
  collection: 'project.view.collection',
  sprint: 'project.view.sprint',
}

export const VIEW_ICON: Record<string, LucideIcon> = {
  board: SquareKanban,
  table: Table,
  gallery: LayoutGrid,
  calendar: Calendar,
  list: List,
  timeline: Clock,
  gantt: CalendarRange,
  chart: BarChart3,
  dashboard: LayoutDashboard,
  collection: FolderOpen,
  sprint: Target,
}

// Templates ship canonical English titles; treat them as defaults so a zh UI localizes them
// instead of mixing languages. A title the user actually typed is kept verbatim.
export const VIEW_DEFAULT_TITLE: Record<string, string> = {
  board: 'Board', table: 'Table', gallery: 'Gallery', calendar: 'Calendar', list: 'List',
  timeline: 'Timeline', gantt: 'Gantt', chart: 'Chart', dashboard: 'Dashboard', collection: 'Collection',
  sprint: 'Sprint',
}

export function viewTabLabel(view: { title: string, viewType: string }): string {
  const localized = t(VIEW_LABEL[view.viewType] ?? 'project.view.table')
  return !view.title || view.title === VIEW_DEFAULT_TITLE[view.viewType] ? localized : view.title
}

// These surfaces carry their own "add the first card" affordance, so an empty board must still draw
// them: replacing them with a blank state leaves a new board with no way to start from that tab.
export const EMPTY_CAPABLE_VIEWS = new Set(['board', 'gallery', 'list', 'calendar', 'chart', 'collection', 'sprint'])

export const LAST_VIEW_KEY = 'inkstone.project.lastView.'
export const EMPTY_BADGES: ProjectCardBadges = { description: false, comments: 0, checked: 0, checkboxes: 0 }

export function readLastViewId(boardId: string): string | null {
  try {
    return localStorage.getItem(LAST_VIEW_KEY + boardId)
  } catch { /* storage unavailable (private mode): fall back to the first view */
    return null
  }
}

export function writeLastViewId(boardId: string, viewId: string): void {
  try {
    localStorage.setItem(LAST_VIEW_KEY + boardId, viewId)
  } catch { /* best-effort: remembering the last view is optional */
  }
}
export function Swimlanes({ cards, properties, fields, kanbanProps }: {
  cards: ProjectCard[]
  properties: ProjectProperty[]
  fields: ProjectViewFields
  kanbanProps: Omit<Parameters<typeof KanbanView>[0], 'cards'>
}): ReactElement {
  const laneProperty = properties.find((property) => property.id === fields.swimlaneBy)
  const people = useProjectPeople()
  const locale = useLocale()
  const keys = projectGroupKeys(cards, fields.swimlaneBy, properties)
  const buckets = new Map<string, ProjectCard[]>()
  for (const card of cards) {
    const key = (laneProperty ? card.values[laneProperty.id] : '') ?? ''
    const list = buckets.get(key)
    if (list) list.push(card)
    else buckets.set(key, [card])
  }
  return (
    <div className="pv-scroll min-h-0 flex-1 overflow-y-auto">
      {keys.map((key) => {
        const laneCards = buckets.get(key) ?? []
        return (
          <section key={key || 'none'} className="pv-lane" data-swimlane={key}>
            <h3 className="pv-lane-head">
              <span className="min-w-0 flex-1 truncate">{key === '' ? t('project.view.no_value') : projectGroupLabel(laneProperty, key, people, locale)}</span>
              <span className="pv-head-count">{laneCards.length}</span>
            </h3>
            <div className="flex h-[var(--pv-swimlane-h)]">
              <KanbanView cards={laneCards} {...kanbanProps} />
            </div>
          </section>
        )
      })}
    </div>
  )
}

