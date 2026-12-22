import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectBoardBundle, ProjectViewFields, ProjectViewPatch, ProjectViewType } from '@shared/project/model'
import { emptyProjectViewFields, PROJECT_VIEW_TYPES } from '@shared/project/model'
import { projectDayToStamp } from '@shared/project/date'
import { mergeSettingsPatch } from '@shared/constants'
import { initI18n, initI18nForReading, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { useSession } from '../../store/session'
import { BoardViews } from './BoardViews'
import * as api from './api'
import * as overlay from '../../components/overlay'

vi.spyOn(api, 'fetchProjectCardMarks').mockResolvedValue({ starred: [], pinned: [] })
vi.spyOn(api, 'fetchBoardDefaultView').mockResolvedValue(null)
vi.spyOn(api, 'saveBoardDefaultView').mockResolvedValue(undefined)
vi.spyOn(api, 'batchPatchProjectBoard').mockResolvedValue(undefined)

const stamps = { createdBy: 'u1', modifiedBy: 'u1', createAt: 1, updateAt: 1, deleteAt: 0 }

function bundle(): ProjectBoardBundle {
  return {
    board: { id: 'b1', ownerId: 'u1', type: 'P', minimumRole: '', title: 'B', description: '', icon: '', showDescription: false, isTemplate: false, templateVersion: 0, archived: false, ...stamps },
    properties: [
      { id: 'ps', name: 'Status', type: 'select', options: [{ id: 'o1', value: 'Open', color: '', category: 'todo' }, { id: 'o2', value: 'Done', color: '', category: 'done' }] },
      { id: 'pt', name: 'Notes', type: 'text', options: [] },
    ],
    views: [
      { id: 'v1', boardId: 'b1', title: 'Table', viewType: 'table', fields: emptyProjectViewFields(), position: 0, ...stamps },
      { id: 'v2', boardId: 'b1', title: 'Board', viewType: 'board', fields: { ...emptyProjectViewFields(), groupById: 'ps' }, position: 1, ...stamps },
    ],
    cards: [
      { id: 'c1', boardId: 'b1', parentId: '', title: 'Alpha', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o1', pt: 'hello' }, ...stamps },
      { id: 'c2', boardId: 'b1', parentId: '', title: 'Beta', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o2' }, ...stamps },
      { id: 'c3', boardId: 'b1', parentId: '', title: 'Gamma', icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps },
    ],
    contents: [], comments: [], members: [], people: {}, role: 'admin', cursor: 1, propertyRevision: 1,
  }
}

let view: RenderedElement
let restoreSettingsUpdate: (() => void) | undefined
async function mount(custom?: ProjectBoardBundle, publicView = false) {
  const props = { bundle: custom ?? bundle(), canEdit: !publicView, publicView, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }
  await act(async () => {
    view = renderElement(createElement(BoardViews, props))
  })
  return props
}
/** Opens a SelectMenu by its accessible name and reads the rows it offers. */
async function menuLabels(label: string): Promise<string[]> {
  const trigger = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, `no select named ${label}`).not.toBeNull()
  await act(async () => { trigger!.click() })
  return [...document.querySelectorAll('[role="menuitemcheckbox"], [role="menuitem"]')].map((row) => row.textContent ?? '')
}

beforeAll(async () => {
  await Promise.all([
    import('./views/KanbanView'), import('./views/TableView'), import('./views/GalleryView'),
    import('./views/CalendarView'), import('./views/ListView'), import('./views/TimelineView'),
    import('./views/GanttView'), import('./views/ChartView'), import('./views/DashboardView'),
    import('./views/CollectionView'), import('./views/SprintView'),
  ])
  await initI18n()
})

beforeEach(() => {
  localStorage.clear()
  vi.mocked(api.saveBoardDefaultView).mockClear()
  const updateSettings = useSession.getState().updateSettings
  useSession.setState((state) => ({
    settings: { ...state.settings, project: { ...state.settings.project, personalViews: {} } },
    updateSettings: (patch: Parameters<typeof updateSettings>[0]) => {
      useSession.setState((current) => ({ settings: mergeSettingsPatch(current.settings, patch) }))
    },
  }))
  restoreSettingsUpdate = () => useSession.setState({ updateSettings })
})
afterEach(() => {
  view?.unmount()
  restoreSettingsUpdate?.()
  restoreSettingsUpdate = undefined
})

describe('view read failures', () => {
  it('shows a retryable dashboard activity error instead of no activity', async () => {
    const activity = vi.spyOn(api, 'fetchBoardActivity').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce([])
    try {
      const b = bundle()
      b.views = [{ id: 'v1', boardId: 'b1', title: 'Dashboard', viewType: 'dashboard', fields: emptyProjectViewFields(), position: 0, ...stamps }]
      await mount(b)
      const panel = view.container.querySelector(`section[aria-label="${t('project.dashboard.activity')}"]`)!
      expect(panel.querySelector('[role="alert"]')?.textContent).toContain(t('project.common.load_failed'))
      expect(panel.textContent).not.toContain(t('project.dashboard.nothing_here'))
      await act(async () => { [...panel.querySelectorAll('button')].find((button) => button.textContent === t('project.common.retry'))!.click() })
      expect(activity).toHaveBeenCalledTimes(2)
    } finally {
      activity.mockRestore()
    }
  })

  it('preserves timeline dependencies and offers retry when their read fails', async () => {
    const links = vi.spyOn(api, 'fetchBoardLinks').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce([])
    try {
      const b = bundle()
      b.views = [{ id: 'v1', boardId: 'b1', title: 'Timeline', viewType: 'timeline', fields: emptyProjectViewFields(), position: 0, ...stamps }]
      await mount(b)
      expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(t('project.common.load_failed'))
      await act(async () => { [...view.container.querySelectorAll('button')].find((button) => button.textContent === t('project.common.retry'))!.click() })
      expect(links).toHaveBeenCalledTimes(2)
    } finally {
      links.mockRestore()
    }
  })
})

describe('public views', () => {
  it('renders dashboard, sprint and collection without member-only requests', async () => {
    const activity = vi.spyOn(api, 'fetchBoardActivity').mockResolvedValue([])
    const files = vi.spyOn(api, 'listBoardFiles').mockResolvedValue([])
    const sprints = vi.spyOn(api, 'fetchProjectSprints').mockResolvedValue([])
    const detail = vi.spyOn(api, 'fetchProjectSprintDetail').mockResolvedValue({} as never)
    try {
      for (const viewType of ['dashboard', 'sprint', 'collection'] as const) {
        const b = bundle()
        b.views = [{ id: 'v1', boardId: 'b1', title: viewType, viewType, fields: emptyProjectViewFields(), position: 0, ...stamps }]
        await mount(b, true)
        expect(view.container.querySelector(`[data-view="${viewType}"]`)).not.toBeNull()
        view.unmount()
      }
      expect(activity).not.toHaveBeenCalled()
      expect(files).not.toHaveBeenCalled()
      expect(sprints).not.toHaveBeenCalled()
      expect(detail).not.toHaveBeenCalled()
    } finally {
      activity.mockRestore()
      files.mockRestore()
      sprints.mockRestore()
      detail.mockRestore()
    }
  })
})

describe('the table view', () => {
  it('renders a column per property and a row per card with display values', async () => {
    await mount()
    const headers = [...view.container.querySelectorAll('thead th')].map((th) => th.textContent)
    expect(headers.some((header) => header.includes('Status'))).toBe(true)
    expect(headers.some((header) => header.includes('Notes'))).toBe(true)
    const rows = [...view.container.querySelectorAll('tbody tr[data-project-card]')]
    expect(rows).toHaveLength(3)
    expect(rows[0]!.textContent).toContain('Alpha')
    expect(rows[0]!.textContent).toContain('Open')
    expect(rows[0]!.textContent).toContain('hello')
  })
})

describe('the board view', () => {
  it('groups cards into option columns plus a no-value column', async () => {
    await mount()
    const boardTab = [...view.container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Board')
    await act(async () => { boardTab?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
    const columns = [...view.container.querySelectorAll('section')]
    const labels = columns.map((column) => column.getAttribute('aria-label'))
    expect(labels).toEqual(['Open', 'Done', t('project.view.no_value')])
    expect(columns[0]!.querySelectorAll('[data-project-card]')).toHaveLength(1)
    expect(columns[0]!.textContent).toContain('Alpha')
    expect(columns[2]!.textContent).toContain('Gamma')
  })
})

describe('view tab labels', () => {
  afterEach(async () => { await initI18nForReading('en-US') })
  it('labels every untitled view tab with its own type, not the table fallback', async () => {
    const base = bundle()
    base.views = PROJECT_VIEW_TYPES.map((viewType: ProjectViewType, index) => ({
      id: `v${index}`, boardId: 'b1', title: '', viewType, fields: emptyProjectViewFields(), position: index, ...stamps,
    }))
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const labels = [...view.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
    expect(labels).toEqual(PROJECT_VIEW_TYPES.map((viewType) => t(`project.view.${viewType}` as Parameters<typeof t>[0])))
    expect(labels).toContain(t('project.view.list'))
    expect(labels).toContain(t('project.view.gantt'))
    for (const tab of view.container.querySelectorAll('[role="tab"]')) {
      expect(tab.className).toContain('whitespace-nowrap')
      expect(tab.className).toContain('shrink-0')
    }
    expect(view.container.querySelector('[role="tablist"]')!.className).toContain('overflow-x-auto')
  })

  it('localizes a canonical English template title instead of mixing languages', async () => {
    await initI18nForReading('zh-CN')
    const base = bundle()
    base.views = [{ ...base.views[0]!, title: 'Table' }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelector('[role="tab"]')!.textContent).toBe(t('project.view.table'))
  })

  it('keeps a user-typed view title verbatim', async () => {
    const base = bundle()
    base.views = [{ ...base.views[0]!, title: '我的视图' }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelector('[role="tab"]')!.textContent).toBe('我的视图')
  })
})

describe('board column hide and cross-column drag (C-2)', () => {
  async function mountBoard(onPatch: ReturnType<typeof vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>>, onPatchCard: ReturnType<typeof vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>>, onDragCards?: (patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => Promise<void>) {
    const base = bundle()
    base.views = [base.views[1]!]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: onPatch, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard, onDragCards, onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
  }

  it('hide column persists hiddenOptionIds', async () => {
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    await mountBoard(onPatch, vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined))
    const menu = view.container.querySelector<HTMLButtonElement>(`button[aria-label="Open ${t('project.view.menu')}"]`)
    expect(menu, 'no column menu').not.toBeNull()
    await act(async () => { menu!.click() })
    const hide = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent === t('project.view.hide_column'))
    expect(hide, 'hide is not in the column menu').toBeDefined()
    await act(async () => { hide!.click() })
    expect(onPatch).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v2']?.hiddenOptionIds).toEqual(['o1'])
  })

  it('dragging a card into another column commits group value and manual order together', async () => {
    const onPatchCard = vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined)
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    const onDragCards = vi.fn<(patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => Promise<void>>().mockResolvedValue(undefined)
    await mountBoard(onPatch, onPatchCard, onDragCards)
    // jsdom lays nothing out, so the drag engine is given the geometry a real board would have.
    const zones = [...view.container.querySelectorAll<HTMLElement>('[data-drag-zone]')]
    zones.forEach((zone, index) => {
      zone.getBoundingClientRect = () => ({ left: index * 300, right: index * 300 + 280, top: 0, bottom: 600, width: 280, height: 600, x: index * 300, y: 0, toJSON: () => ({}) })
    })
    for (const id of ['c1', 'c2']) {
      const card = view.container.querySelector<HTMLElement>(`[data-drag-id="${id}"]`)!
      const top = id === 'c1' ? 0 : 0
      const left = id === 'c1' ? 0 : 300
      card.getBoundingClientRect = () => ({ left, right: left + 280, top, bottom: top + 80, width: 280, height: 80, x: left, y: top, toJSON: () => ({}) })
    }
    const grip = view.container.querySelector<HTMLElement>('[data-drag-id="c1"] [data-drag-handle]')!
    const down = new Event('pointerdown', { bubbles: true, cancelable: true }) as PointerEvent
    Object.defineProperties(down, { clientX: { value: 10 }, clientY: { value: 10 }, button: { value: 0 }, pointerType: { value: 'mouse' } })
    await act(async () => { grip.dispatchEvent(down) })
    const move = new Event('pointermove', { bubbles: true, cancelable: true }) as PointerEvent
    Object.defineProperties(move, { clientX: { value: 320 }, clientY: { value: 120 } })
    await act(async () => { window.dispatchEvent(move) })
    await act(async () => { window.dispatchEvent(new Event('pointerup')) })
    expect(onPatchCard).not.toHaveBeenCalled()
    expect(onPatch).not.toHaveBeenCalled()
    expect(onDragCards).toHaveBeenCalledWith(
      [{ id: 'c1', patch: { values: { ps: 'o2' } } }],
      ['c2', 'c1', 'c3'],
    )
    expect(api.batchPatchProjectBoard).not.toHaveBeenCalled()
  })

  it('moves a card between columns with Enter, ArrowRight and Enter on its grip', async () => {
    const onPatchCard = vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined)
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    const onDragCards = vi.fn<(patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => Promise<void>>().mockResolvedValue(undefined)
    await mountBoard(onPatch, onPatchCard, onDragCards)
    const grip = view.container.querySelector<HTMLButtonElement>('[data-drag-id="c1"] [data-drag-handle]')!
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(grip.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onDragCards).toHaveBeenCalledWith(
      [{ id: 'c1', patch: { values: { ps: 'o2' } } }],
      ['c1', 'c2', 'c3'],
    )
    expect(grip.getAttribute('aria-pressed')).toBe('false')
  })

  it('cancels a keyboard pickup with Escape without writing', async () => {
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    const onDragCards = vi.fn<(patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => Promise<void>>().mockResolvedValue(undefined)
    await mountBoard(onPatch, vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined), onDragCards)
    const grip = view.container.querySelector<HTMLButtonElement>('[data-drag-id="c1"] [data-drag-handle]')!
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(onDragCards).not.toHaveBeenCalled()
    expect(grip.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await act(async () => { view.container.querySelector<HTMLButtonElement>('.pv-card-title')!.focus() })
    expect(grip.getAttribute('aria-pressed')).toBe('false')
  })

  it('reorders columns with the keyboard grip', async () => {
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    await mountBoard(onPatch, vi.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined))
    const grip = view.container.querySelector<HTMLButtonElement>('[data-column-grip="Open"]')!
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onPatch).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v2']?.columnOrder).toEqual(['o2', 'o1', ''])
  })
})

describe('table group rows, collapse, inline edit, column reorder (C-3/C-22)', () => {
  async function mountTable(fields: Partial<ProjectViewFields>, onPatchView: (id: string, patch: ProjectViewPatch) => Promise<void>, onPatchCard: (id: string, patch: Record<string, unknown>) => Promise<void>) {
    const base = bundle()
    base.views = [{ ...base.views[0]!, fields: { ...emptyProjectViewFields(), ...fields } }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard, onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
  }

  it('group header collapse persists collapsedOptionIds and hides rows', async () => {
    const onPatchView = vi.fn().mockResolvedValue(undefined)
    await mountTable({ groupById: 'ps' }, onPatchView, vi.fn().mockResolvedValue(undefined))
    const toggle = view.container.querySelector('tbody button[aria-expanded="true"]') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    await act(async () => { toggle.click() })
    expect(onPatchView).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v1']?.collapsedOptionIds).toEqual(['o1'])
  })

  it('a collapsed group renders no card rows', async () => {
    await mountTable({ groupById: 'ps', collapsedOptionIds: ['o1'] }, vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined))
    expect(view.container.querySelector('[data-project-card="c1"]')).toBeNull()
    expect(view.container.querySelector('[data-project-card="c2"]')).not.toBeNull()
  })

  it('the no-value group can be collapsed with the empty-string key', async () => {
    await mountTable({ groupById: 'ps', collapsedOptionIds: [''] }, vi.fn().mockResolvedValue(undefined), vi.fn().mockResolvedValue(undefined))
    expect(view.container.querySelector('[data-project-card="c3"]')).toBeNull()
    expect(view.container.querySelector('[data-project-card="c1"]')).not.toBeNull()
  })

  it('clicking a cell opens the inline editor and commits via onPatchCard', async () => {
    const onPatchCard = vi.fn().mockResolvedValue(undefined)
    await mountTable({}, vi.fn().mockResolvedValue(undefined), onPatchCard)
    const cell = view.container.querySelector('[data-project-card="c1"] td:nth-child(3) button') as HTMLButtonElement
    await act(async () => { cell.click() })
    const trigger = view.container.querySelector<HTMLButtonElement>('[data-project-card="c1"] button[aria-label="Status"]')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger!.click() })
    const done = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitem"]')].find((row) => row.textContent === 'Done')
    expect(done, 'no Done row in the cell picker').toBeDefined()
    await act(async () => { done!.click() })
    expect(onPatchCard).toHaveBeenCalledWith('c1', { values: { ps: 'o2' } })
  })

  it('dragging a header reorders visiblePropertyIds', async () => {
    const onPatchView = vi.fn().mockResolvedValue(undefined)
    await mountTable({}, onPatchView, vi.fn().mockResolvedValue(undefined))
    const headers = [...view.container.querySelectorAll<HTMLElement>('thead th[data-column-id]')]
    // jsdom lays nothing out, so the drag reads the bands a real table would report.
    headers.forEach((node, index) => {
      node.getBoundingClientRect = () => ({ left: index * 200, right: index * 200 + 190, top: 0, bottom: 40, width: 190, height: 40, x: index * 200, y: 0, toJSON: () => ({}) })
    })
    const grip = headers[1]!.querySelector<HTMLElement>('[data-column-grip]')!
    const fire = (type: string, x: number, target: EventTarget = window): void => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20, button: 0, pointerId: 1, pointerType: 'mouse' }))
    }
    await act(async () => { fire('pointerdown', 210, grip) })
    await act(async () => { fire('pointermove', 100) })
    await act(async () => { fire('pointerup', 100) })
    expect(onPatchView).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v1']?.visiblePropertyIds).toEqual(['pt', 'ps'])
  })

  it('merges rapid personal view patches without writing the shared view', async () => {
    const onPatchView = vi.fn().mockResolvedValue(undefined)
    await mountTable({}, onPatchView, vi.fn().mockResolvedValue(undefined))
    const grip = view.container.querySelector<HTMLElement>(`[role="separator"][aria-label="${t('project.view.resize_column')}"]`)!
    const press = (): void => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) }
    await act(async () => { press(); press() })
    expect(onPatchView).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v1']?.columnWidths).toEqual({ ps: 192 })
  })
})

describe('multi-select and batch delete (B-10)', () => {
  it('ctrl-click selects cards and delete-selected calls the batch endpoint', async () => {
    localStorage.clear()
    const batchDelete = vi.spyOn(api, 'batchDeleteProjectBoard').mockResolvedValue(undefined)
    const confirmed = vi.spyOn(overlay, 'confirm').mockResolvedValue(true)
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: bundle(), canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh }))
    })
    for (const id of ['c1', 'c2']) {
      const title = view.container.querySelector(`[data-project-card="${id}"] td button`) as HTMLButtonElement
      await act(async () => { title.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })) })
    }
    expect(view.container.querySelector('[role="toolbar"]')?.textContent).toContain(t('project.view.selected_count', { count: 2 }))
    const del = [...view.container.querySelectorAll('[role="toolbar"] button')].find((b) => b.textContent === t('project.view.delete_selected')) as HTMLButtonElement
    await act(async () => { del.click() })
    expect(confirmed).toHaveBeenCalled()
    expect(batchDelete).toHaveBeenCalledWith('b1', { cardIds: ['c1', 'c2'] })
    expect(onRefresh).toHaveBeenCalled()
    batchDelete.mockRestore()
    confirmed.mockRestore()
  })

  it('drops hidden cards from the selection before a batch delete', async () => {
    localStorage.clear()
    const batchDelete = vi.spyOn(api, 'batchDeleteProjectBoard').mockResolvedValue(undefined)
    const confirmed = vi.spyOn(overlay, 'confirm').mockResolvedValue(true)
    const props = await mount()
    for (const id of ['c1', 'c2']) {
      const title = view.container.querySelector(`[data-project-card="${id}"] td button`) as HTMLButtonElement
      await act(async () => { title.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })) })
    }
    const filtered = bundle()
    filtered.views[0]!.fields.filter = { operation: 'and', filters: [{ propertyId: 'pt', condition: 'isSet', values: [] }] }
    await act(async () => { view.rerender(createElement(BoardViews, { ...props, bundle: filtered })) })
    expect(view.container.querySelector('[role="toolbar"]')?.textContent).toContain(t('project.view.selected_count', { count: 1 }))
    const del = [...view.container.querySelectorAll('[role="toolbar"] button')].find((button) => button.textContent === t('project.view.delete_selected')) as HTMLButtonElement
    await act(async () => { del.click() })
    expect(batchDelete).toHaveBeenCalledWith('b1', { cardIds: ['c1'] })
    batchDelete.mockRestore()
    confirmed.mockRestore()
  })
})

describe('select option color chip (R2-6, R3-12)', () => {
  it('renders a tinted chip for the reference token an archive actually stores', async () => {
    localStorage.clear()
    const base = bundle()
    base.properties = base.properties.map((p) => (p.id === 'ps' ? { ...p, options: p.options.map((o) => (o.id === 'o1' ? { ...o, color: 'propColorRed' } : o)) } : p))
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const chip = view.container.querySelector('[data-project-card="c1"] td span[style]') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.getAttribute('style')).toContain('background-color')
    expect(chip.getAttribute('style')).toContain('--kanban-tag-red-fg')
    expect(chip.textContent).toBe('Open')
  })
})

describe('column resize grip (C-17)', () => {
  it('ArrowRight on the grip persists a wider columnWidth', async () => {
    localStorage.clear()
    const onPatchView = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: bundle(), canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const grip = view.container.querySelector(`[role="separator"][aria-label="${t('project.view.resize_column')}"]`) as HTMLButtonElement
    expect(grip).not.toBeNull()
    await act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })) })
    expect(onPatchView).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v1']?.columnWidths).toEqual({ ps: 176 })
  })
})

describe('hidden card count (C-18)', () => {
  it('reports how many cards the active filter hides', async () => {
    const base = bundle()
    base.views = [{ ...base.views[0]!, fields: { ...emptyProjectViewFields(), filter: { operation: 'and', filters: [{ propertyId: 'pt', condition: 'contains', values: ['hello'] }] } } }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const status = view.container.querySelector('[role="status"]')
    expect(status?.textContent).toBe(t('project.view.hidden_count', { count: 2 }))
  })

  it('shows no hint when nothing is filtered out', async () => {
    await mount()
    expect(view.container.querySelector('[role="status"]')).toBeNull()
  })
})

describe('last opened view memory (E-13)', () => {
  afterEach(() => { localStorage.clear() })

  it('restores the remembered view and persists a new selection', async () => {
    localStorage.setItem('inkstone.project.lastView.b1', 'v2')
    await mount()
    const tabs = [...view.container.querySelectorAll('[data-view-tabs] button[role="tab"]')]
    expect(tabs.find((tab) => tab.textContent === 'Board')?.getAttribute('aria-selected')).toBe('true')
    const tableTab = tabs.find((tab) => tab.textContent === 'Table')!
    await act(async () => { tableTab.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
    expect(localStorage.getItem('inkstone.project.lastView.b1')).toBe('v1')
  })
})

describe('view tab order (C-23)', () => {
  it('sorts tabs alphabetically with leading emoji stripped', async () => {
    const base = bundle()
    base.views = [
      { ...base.views[0]!, id: 'vz', title: '🗺️ Zebra' },
      { ...base.views[1]!, id: 'va', title: 'Apple' },
    ]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const labels = [...view.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)
    expect(labels).toEqual(['Apple', '🗺️ Zebra'])
  })
})

describe('view search (C-12)', () => {
  it('narrows rows by title and by property display text', async () => {
    await mount()
    const input = view.container.querySelector(`input[aria-label="${t('project.view.search')}"]`) as HTMLInputElement
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'open')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rows = [...view.container.querySelectorAll('tbody tr[data-project-card]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.textContent).toContain('Alpha')
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe(t('project.view.hidden_count', { count: 2 }))
  })
})

describe('view actions menu (C-1/C-15)', () => {
  async function openMenu(): Promise<void> {
    const anchor = view.container.querySelector(`button[aria-label="${t('project.view.menu')}"]`) as HTMLButtonElement
    expect(anchor).not.toBeNull()
    await act(async () => { anchor.click() })
  }
  function item(label: string): HTMLButtonElement {
    const entry = [...document.body.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === label) as HTMLButtonElement
    expect(entry).not.toBeNull()
    return entry
  }

  it('duplicates and deletes the active view through the host', async () => {
    const onDeleteView = vi.fn()
    const onDuplicateView = vi.fn()
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: bundle(), canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView, onDuplicateView, onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    await openMenu()
    await act(async () => { item(t('project.view.duplicate')).click() })
    expect(onDuplicateView).toHaveBeenCalledWith('v1')
    await openMenu()
    await act(async () => { item(t('project.view.delete')).click() })
    expect(onDeleteView).toHaveBeenCalledWith('v1')
  })

  it('offers CSV and archive exports', async () => {
    await mount()
    await openMenu()
    const labels = [...document.body.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent)
    expect(labels).toContain(t('project.view.export_csv'))
    expect(labels).toContain(t('project.view.export_archive'))
  })

  it('keeps the last view undeletable', async () => {
    const base = bundle()
    base.views = [base.views[0]!]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    await openMenu()
    expect(item(t('project.view.delete')).disabled).toBe(true)
  })
})

describe('personal view preferences', () => {
  it('renders a public board with only the required callback and links tabs to the shared panel', async () => {
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: bundle(), canEdit: false, publicView: true, onOpenCard: vi.fn() }))
    })
    const tabs = [...view.container.querySelectorAll('[role="tab"]')]
    expect(tabs.length).toBeGreaterThan(0)
    for (const tab of tabs) expect(tab.getAttribute('aria-controls')).toBe('project-view-panel')
    expect(view.container.querySelector('#project-view-panel')?.getAttribute('role')).toBe('tabpanel')
  })

  it('labels personal view settings and resets them from the settings dialog', async () => {
    useSession.setState((state) => ({
      settings: { ...state.settings, project: { ...state.settings.project, personalViews: { 'b1:v1': { cardSize: 'compact' } } } },
    }))
    await mount(bundle())
    const properties = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('project.view.properties')}"]`)
    expect(properties).not.toBeNull()
    await act(async () => { properties!.click() })
    expect(document.body.textContent).toContain(t('project.view.personal_hint'))
    const reset = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === t('project.view.reset_shared'))
    expect(reset).toBeDefined()
    await act(async () => { reset!.click() })
    expect(useSession.getState().settings.project.personalViews['b1:v1']).toEqual({})
  })

  it('disables personal controls on a public share', async () => {
    await mount(bundle(), true)
    expect(view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('project.view.density')}"]`)?.disabled).toBe(true)
    expect(view.container.querySelector(`button[aria-label="${t('project.view.filter')}"]`)).toBeNull()
  })

  it('lets a viewer personalize density without patching the shared view', async () => {
    const shared = bundle()
    const onPatchView = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      view = renderElement(createElement(BoardViews, {
        bundle: shared, canEdit: false, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(),
        onPatchView, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(),
        onPatchCard: vi.fn(), onAddGroupOption: vi.fn(), onRenameGroupOption: vi.fn(), onSetGroupOptionColor: vi.fn(),
        onCardCreated: vi.fn(), onRefresh: vi.fn(),
      }))
    })
    const density = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('project.view.density')}"]`)!
    expect(density.disabled).toBe(false)
    await act(async () => { density.click() })
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')].find((button) => button.textContent === t('project.view.density_compact'))!.click() })
    expect(useSession.getState().settings.project.personalViews['b1:v1']?.cardSize).toBe('compact')
    expect(shared.views[0]!.fields.cardSize).toBeUndefined()
    expect(onPatchView).not.toHaveBeenCalled()
  })
})

describe('display by and group by (C-13/C-6)', () => {
  it('offers the date property picker on a calendar view', async () => {
    const base = bundle()
    base.properties = [...base.properties, { id: 'pd', name: 'Due', type: 'date', options: [] }]
    base.views = [{ ...base.views[0]!, id: 'vc', viewType: 'calendar' }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(await menuLabels(t('project.view.display_by'))).toContain('Due')
  })

  it('groups by every groupable type, not only select and person', async () => {
    const base = bundle()
    base.properties = [...base.properties, { id: 'pn', name: 'Estimate', type: 'number', options: [] }]
    base.views = [{ ...base.views[1]!, id: 'vb' }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(await menuLabels(t('project.view.group_by'))).toContain('Estimate')
  })
})

describe('subtask hierarchy in views', () => {
  it('hides subtasks from flat root table rows and reveals them on expand', async () => {
    const b = bundle()
    b.cards = [
      { id: 'c1', boardId: 'b1', parentId: '', title: 'Parent Card', icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps },
      { id: 'c2', boardId: 'b1', parentId: 'c1', title: 'Child Card', icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps },
    ]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelectorAll('tbody tr[data-project-card]')).toHaveLength(1)
    expect(view.container.textContent).toContain('Parent Card')
    expect(view.container.textContent).not.toContain('Child Card')

    const expandBtn = view.container.querySelector(`button[aria-label="${t('project.card.expand_subtasks')}"]`) as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    await act(async () => {
      expandBtn.click()
    })

    expect(view.container.querySelectorAll('tbody tr[data-project-card]')).toHaveLength(2)
    expect(view.container.textContent).toContain('Child Card')
  })

  it('does not reveal a filtered-out child when its parent is expanded', async () => {
    const b = bundle()
    b.cards = [
      { id: 'c1', boardId: 'b1', parentId: '', title: 'Parent Card', icon: '', isTemplate: false, contentOrder: [], values: { pt: 'show' }, ...stamps },
      { id: 'c2', boardId: 'b1', parentId: 'c1', title: 'Hidden Child', icon: '', isTemplate: false, contentOrder: [], values: { pt: 'hide' }, ...stamps },
    ]
    b.views[0]!.fields.filter = { operation: 'and', filters: [{ propertyId: 'pt', condition: 'contains', values: ['show'] }] }
    await mount(b)
    const expandBtn = view.container.querySelector(`button[aria-label="${t('project.card.expand_subtasks')}"]`) as HTMLButtonElement | null
    expect(expandBtn).toBeNull()
    expect(view.container.querySelectorAll('tbody tr[data-project-card]')).toHaveLength(1)
    expect(view.container.textContent).not.toContain('Hidden Child')
  })

  it('nests subtasks inside kanban parent cards with progress badge and expandable checklist', async () => {
    const b = bundle()
    b.cards = [
      { id: 'c1', boardId: 'b1', parentId: '', title: 'Parent Kanban', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o1' }, ...stamps },
      { id: 'c2', boardId: 'b1', parentId: 'c1', title: 'Subtask Kanban', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o1' }, ...stamps },
    ]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const boardTab = [...view.container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Board')
    await act(async () => { boardTab?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })

    const columns = [...view.container.querySelectorAll('section')]
    expect(columns[0]!.querySelectorAll('[data-project-card]')).toHaveLength(1)
    expect(columns[0]!.textContent).toContain('Parent Kanban')
    expect(columns[0]!.textContent).not.toContain('Subtask Kanban')

    const expandBtn = columns[0]!.querySelector(`button[aria-label="${t('project.card.expand_subtasks')}"]`) as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    await act(async () => {
      expandBtn.click()
    })
    expect(columns[0]!.textContent).toContain('Subtask Kanban')
  })

  it('opens context menu on card right-click with action options', async () => {
    await mount()
    const cardEl = view.container.querySelector('[data-project-card="c1"]')!
    const contextEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 150,
      clientY: 150,
    })
    await act(async () => { cardEl.dispatchEvent(contextEvent) })
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent ?? '')
    expect(items.some((item) => item.includes(t('project.card.open')))).toBe(true)
    expect(items.some((item) => item.includes(t('project.card.mark_done')))).toBe(true)
    expect(items.some((item) => item.includes(t('project.card.add_subtask')))).toBe(true)
    expect(items.some((item) => item.includes(t('project.card.duplicate')))).toBe(true)
    expect(items.some((item) => item.includes(t('project.card.copy_link')))).toBe(true)
    expect(items.some((item) => item.includes(t('project.board.delete_card')))).toBe(true)
  })

  it('renders multi-select option tag chips with hierarchical slash support', async () => {
    const b = bundle()
    b.properties.push({
      id: 'ptags',
      name: 'Tags',
      type: 'multiSelect',
      options: [
        { id: 't1', value: 'feat/auth', color: 'propColorBlue' },
        { id: 't2', value: 'bug/critical', color: '#00ff00' },
      ],
    })
    b.views[0]!.fields.visiblePropertyIds.push('ptags')
    b.cards[0]!.values.ptags = JSON.stringify(['t1', 't2'])
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.textContent).toContain('auth')
    expect(view.container.textContent).toContain('critical')
  })

  it('toggles subtask status using project Checkbox component in board view', async () => {
    const b = bundle()
    b.views = [
      { id: 'v2', boardId: 'b1', title: 'Board', viewType: 'board', fields: { ...emptyProjectViewFields(), groupById: 'ps' }, position: 0, ...stamps },
    ]
    const patchCard = vi.fn().mockResolvedValue(undefined)
    b.cards.push({
      id: 'sub1',
      boardId: 'b1',
      title: 'Subtask 1',
      icon: '',
      parentId: 'c1',
      isTemplate: false,
      contentOrder: [],
      values: {},
      ...stamps,
    })
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: patchCard, onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const expandBtn = view.container.querySelector(`button[aria-label="${t('project.card.expand_subtasks')}"]`) as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    await act(async () => { expandBtn.click() })

    const checkbox = view.container.querySelector('button[role="checkbox"]') as HTMLButtonElement
    expect(checkbox).not.toBeNull()
    await act(async () => { checkbox.click() })
    expect(patchCard).toHaveBeenCalledWith('sub1', expect.anything())
  })

  it('renders subtasks with checkboxes and context menus in list view', async () => {
    const b = bundle()
    b.views = [
      { id: 'v_list', boardId: 'b1', title: 'List', viewType: 'list', fields: { ...emptyProjectViewFields(), groupById: '' }, position: 0, ...stamps },
    ]
    b.cards.push({
      id: 'sub_list',
      boardId: 'b1',
      title: 'Nested list subtask',
      icon: '',
      parentId: 'c1',
      isTemplate: false,
      contentOrder: [],
      values: {},
      ...stamps,
    })
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })

    expect(view.container.textContent).toContain('Alpha')
    const expandBtn = view.container.querySelector('button[aria-label="' + t('project.card.expand_subtasks') + '"]') as HTMLButtonElement
    expect(expandBtn).not.toBeNull()
    await act(async () => { expandBtn.click() })
    expect(view.container.textContent).toContain('Nested list subtask')
  })

  it('opens context menu on card right-click in gallery view', async () => {
    const b = bundle()
    b.views = [
      { id: 'v_gallery', boardId: 'b1', title: 'Gallery', viewType: 'gallery', fields: { ...emptyProjectViewFields(), groupById: '' }, position: 0, ...stamps },
    ]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: b, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })

    const cardEl = view.container.querySelector('[data-project-card="c1"]')!
    expect(cardEl).not.toBeNull()
    const contextEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 120,
    })
    await act(async () => { cardEl.dispatchEvent(contextEvent) })
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent ?? '')
    expect(items.some((item) => item.includes(t('project.card.open')))).toBe(true)
  })
})
describe('calculation labels (R3-14)', () => {
  it('names the summaries in the interface language rather than the raw identifier', async () => {
    localStorage.clear()
    await mount()
    const options = await menuLabels('Status')
    expect(options).toContain(t('project.calc.percentempty'))
    expect(options).not.toContain('percentEmpty')
    expect(options).not.toContain('countUniqueValue')
  })
})

describe('the board card face (R3-19)', () => {
  async function mountBoardWith(extra: Partial<ProjectBoardBundle>): Promise<void> {
    const base = { ...bundle(), ...extra }
    base.views = [{ id: 'v2', boardId: 'b1', title: 'Board', viewType: 'board', fields: { ...emptyProjectViewFields(), groupById: 'ps' }, position: 0, ...stamps }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
  }

  it('repeats the card set properties as chips but not the one the column already names', async () => {
    const base = bundle()
    base.properties = [...base.properties, { id: 'pd', name: 'Due', type: 'date', options: [] }]
    base.cards = [{ id: 'c1', boardId: 'b1', parentId: '', title: 'Alpha', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o1', pt: 'a note', pd: JSON.stringify({ from: projectDayToStamp(new Date(2020, 0, 2)) }) }, ...stamps }]
    await mountBoardWith(base)
    const chips = view.container.querySelector('[data-card-properties="c1"]')
    expect(chips, 'the card wears no property row').not.toBeNull()
    expect(chips!.textContent).toContain('a note')
    expect(chips!.textContent).not.toContain('Open')
    expect(chips!.querySelector('[title="Due"]')?.className).toContain('danger')
  })

  it('draws no property row when the card has no values beyond its column', async () => {
    const base = bundle()
    base.cards = [{ id: 'c1', boardId: 'b1', parentId: '', title: 'Alpha', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'o1' }, ...stamps }]
    await mountBoardWith(base)
    expect(view.container.querySelector('[data-card-properties="c1"]')).toBeNull()
  })

  it('files a card into the column it was typed under', async () => {
    const create = vi.spyOn(api, 'createProjectCard').mockResolvedValue({ id: 'cnew', boardId: 'b1', parentId: '', title: 'Fresh', icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps })
    const base = bundle()
    base.cards = []
    await mountBoardWith(base)
    const fields = [...view.container.querySelectorAll<HTMLInputElement>(`input[aria-label="${t('project.board.new_card')}"]`)]
    expect(fields.length).toBeGreaterThan(1)
    const field = fields[1]!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(field!, 'Fresh'); field!.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => { field!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(create).toHaveBeenCalledWith('b1', { title: 'Fresh', values: { ps: 'o2' } })
    create.mockRestore()
  })
})

describe('the table row furniture (R3-20)', () => {
  it('numbers the rows and selects every card from the header checkbox', async () => {
    localStorage.clear()
    await mount()
    const numbers = [...view.container.querySelectorAll('tbody tr[data-project-card] td:nth-child(2) span.tabular')].map((node) => node.textContent)
    expect(numbers).toEqual(['1', '2', '3'])
    const all = view.container.querySelector<HTMLButtonElement>(`thead [role="checkbox"][aria-label="${t('project.view.select_all')}"]`)
    expect(all, 'no select-all affordance').not.toBeNull()
    await act(async () => { all!.click() })
    expect(view.container.querySelector('[role="toolbar"]')?.textContent).toContain(t('project.view.selected_count', { count: 3 }))
  })

  it('files a card from the footer add row', async () => {
    localStorage.clear()
    const create = vi.spyOn(api, 'createProjectCard').mockResolvedValue({ id: 'cnew', boardId: 'b1', parentId: '', title: 'Row', icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps })
    await mount()
    const add = [...view.container.querySelectorAll<HTMLButtonElement>('tfoot, tbody')].flatMap((node) => [...node.querySelectorAll<HTMLButtonElement>('button')]).find((button) => button.textContent === t('project.view.add_row'))
    expect(add, 'no footer add row').toBeDefined()
    await act(async () => { add!.click() })
    const field = view.container.querySelector<HTMLInputElement>(`input[aria-label="${t('project.view.add_row')}"]`)
    expect(field).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setter.call(field!, 'Row'); field!.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => { field!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(create).toHaveBeenCalledWith('b1', { title: 'Row', values: {} })
    create.mockRestore()
  })
})

describe('the table row budget (R3-16a)', () => {
  it('draws a page at a time and reveals the rest on request', async () => {
    localStorage.clear()
    const base = bundle()
    base.cards = Array.from({ length: 260 }, (_, index) => ({ id: `c${index}`, boardId: 'b1', parentId: '', title: `Card ${index}`, icon: '', isTemplate: false, contentOrder: [], values: {}, ...stamps }))
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelectorAll('tbody tr[data-project-card]')).toHaveLength(200)
    const more = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === t('project.view.show_more', { count: 60 }))
    expect(more, 'no way to reach the remaining rows').toBeDefined()
    await act(async () => { more!.click() })
    expect(view.container.querySelectorAll('tbody tr[data-project-card]')).toHaveLength(260)
  })
})

describe('the column header stays readable (R4-1)', () => {
  async function mountColoured(): Promise<void> {
    const base = bundle()
    base.properties = base.properties.map((p) => (p.id === 'ps' ? { ...p, options: p.options.map((o) => (o.id === 'o1' ? { ...o, color: 'propColorRed' } : o)) } : p))
    base.views = [{ id: 'v2', boardId: 'b1', title: 'Board', viewType: 'board', fields: { ...emptyProjectViewFields(), groupById: 'ps' }, position: 0, ...stamps }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn(), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
  }

  it('keeps no laid-out-but-invisible control in the title row', async () => {
    await mountColoured()
    const header = view.container.querySelector('section[aria-label="Open"] header')!
    expect(header.querySelector('input')).toBeNull()
    expect(header.querySelector(`button[aria-label="Open ${t('project.view.menu')}"]`)).not.toBeNull()
    expect([...header.querySelectorAll('*')].some((node) => (node.getAttribute('class') ?? '').includes('opacity-0'))).toBe(false)
    const title = header.querySelector('button.pv-col-name')!
    expect(title.className).toContain('pv-col-name')
    expect(title.textContent).toBe('Open')
  })

  it('tints the column with the colour picked for its option', async () => {
    await mountColoured()
    const open = view.container.querySelector<HTMLElement>('section[aria-label="Open"]')!
    expect(open.getAttribute('style')).toContain('--pv-col-color')
    expect(open.getAttribute('style')).toContain('--kanban-tag-red-fg')
    expect(open.querySelector('.pv-col-band')).not.toBeNull()
    const done = view.container.querySelector<HTMLElement>('section[aria-label="Done"]')!
    expect(done.getAttribute('style') ?? '').not.toContain('--kanban-tag-red-fg')
  })

  it('moves the summary choice into the menu and writes it back', async () => {
    const onPatch = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    const base = bundle()
    base.views = [{ id: 'v2', boardId: 'b1', title: 'Board', viewType: 'board', fields: { ...emptyProjectViewFields(), groupById: 'ps' }, position: 0, ...stamps }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: onPatch, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    const menu = view.container.querySelector<HTMLButtonElement>(`button[aria-label="Open ${t('project.view.menu')}"]`)!
    await act(async () => { menu.click() })
    const sum = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitem"]')].find((row) => row.textContent === t('project.calc.countnotempty'))
    expect(sum, 'the summary choices are not in the menu').toBeDefined()
    await act(async () => { sum!.click() })
    expect(onPatch).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v2']?.kanbanCalculations).toEqual({ o1: { calculation: 'countNotEmpty', propertyId: 'ps' } })
  })
})

describe('clearing a picker (the merge keeps absent keys)', () => {
  it('stores an empty swimlane rather than omitting it, so the lanes actually turn off', async () => {
    const onPatchView = vi.fn<(id: string, patch: ProjectViewPatch) => Promise<void>>().mockResolvedValue(undefined)
    const base = bundle()
    base.views = [{ ...base.views[1]!, fields: { ...emptyProjectViewFields(), groupById: 'ps', swimlaneBy: 'ps' } }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView, onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelectorAll('[data-swimlane]').length).toBeGreaterThan(0)
    const trigger = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('project.view.swimlane')}"]`)!
    await act(async () => { trigger.click() })
    const blank = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"], [role="menuitem"]')].find((row) => row.textContent === t('project.view.swimlane'))!
    await act(async () => { blank.click() })
    expect(onPatchView).not.toHaveBeenCalled()
    expect(useSession.getState().settings.project.personalViews['b1:v2']?.swimlaneBy).toBe('')
  })

  it('falls back to the first date property when display-by is cleared', async () => {
    const base = bundle()
    base.properties = [...base.properties, { id: 'pd', name: 'Due', type: 'date', options: [] }]
    base.cards = [{ ...base.cards[0]!, values: { ps: 'o1', pd: JSON.stringify({ from: projectDayToStamp(new Date()) }) } }]
    base.views = [{ ...base.views[0]!, id: 'vc', viewType: 'calendar', fields: { ...emptyProjectViewFields(), dateDisplayPropertyId: '' } }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, { bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(), onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(), onActiveViewChange: vi.fn(), onPatchCard: vi.fn().mockResolvedValue(undefined), onAddGroupOption: vi.fn().mockResolvedValue(undefined), onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(), onRefresh: vi.fn().mockResolvedValue(undefined) }))
    })
    expect(view.container.querySelector('[data-calendar-day] [data-project-card="c1"]')).not.toBeNull()
  })
})

describe('the tick works on a board named in Chinese (R7-1)', () => {
  const zhBundle = (): ProjectBoardBundle => {
    const base = bundle()
    base.properties = [
      { id: 'ps', name: '\u72b6\u6001', type: 'select', options: [{ id: 'todo', value: '\u5f85\u529e', color: '', category: 'todo' }, { id: 'doing', value: '\u8fdb\u884c\u4e2d', color: '', category: 'doing' }, { id: 'done', value: '\u5df2\u5b8c\u6210', color: '', category: 'done' }] },
    ]
    base.views = [{ id: 'vl', boardId: 'b1', title: 'List', viewType: 'list', fields: emptyProjectViewFields(), position: 0, ...stamps }]
    base.cards = [
      { id: 'p', boardId: 'b1', parentId: '', title: 'Parent', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'doing' }, ...stamps },
      { id: 'k1', boardId: 'b1', parentId: 'p', title: 'Kid one', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'done' }, ...stamps },
      { id: 'k2', boardId: 'b1', parentId: 'p', title: 'Kid two', icon: '', isTemplate: false, contentOrder: [], values: { ps: 'doing' }, ...stamps },
    ]
    return base
  }

  async function mountZh(onPatchCard: (id: string, patch: Record<string, unknown>) => Promise<void>) {
    await act(async () => {
      view = renderElement(createElement(BoardViews, {
        bundle: zhBundle(), canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(),
        onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(),
        onActiveViewChange: vi.fn(), onPatchCard, onAddGroupOption: vi.fn().mockResolvedValue(undefined),
        onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(),
        onRefresh: vi.fn().mockResolvedValue(undefined),
      }))
    })
  }

  it('ticks an open card to the done option instead of clearing its status', async () => {
    const onPatchCard = vi.fn().mockResolvedValue(undefined)
    await mountZh(onPatchCard)
    const tick = view.container.querySelector<HTMLButtonElement>('[data-project-card="p"] .pv-check')!
    expect(tick.getAttribute('aria-checked')).toBe('false')
    await act(async () => { tick.click() })
    expect(onPatchCard).toHaveBeenCalledWith('p', { values: { ps: 'done' } })
  })

  it('unticks a done card back to the first open option, never to null', async () => {
    const onPatchCard = vi.fn().mockResolvedValue(undefined)
    await mountZh(onPatchCard)
    const expander = view.container.querySelector<HTMLButtonElement>(`[data-project-card="p"] button[aria-label="${t('project.card.expand_subtasks')}"]`)!
    await act(async () => { expander.click() })
    const tick = view.container.querySelector<HTMLButtonElement>('[data-project-card="k1"] .pv-check')!
    expect(tick.getAttribute('aria-checked')).toBe('true')
    await act(async () => { tick.click() })
    expect(onPatchCard).toHaveBeenCalledWith('k1', { values: { ps: 'todo' } })
  })

  it('ticks the parent once its last open child is ticked', async () => {
    const onPatchCard = vi.fn().mockResolvedValue(undefined)
    await mountZh(onPatchCard)
    const expander = view.container.querySelector<HTMLButtonElement>(`[data-project-card="p"] button[aria-label="${t('project.card.expand_subtasks')}"]`)!
    await act(async () => { expander.click() })
    const child = view.container.querySelector<HTMLButtonElement>('[data-project-card="k2"] .pv-check')!
    await act(async () => { child.click() })
    expect(onPatchCard).toHaveBeenCalledWith('k2', { values: { ps: 'done' } })
    expect(onPatchCard).toHaveBeenCalledWith('p', { values: { ps: 'done' } })
  })

  it('batches the child tick and its parent into one write when a batch writer is supplied', async () => {
    const onPatchCardsBatch = vi.fn().mockResolvedValue(undefined)
    const onPatchCard = vi.fn().mockResolvedValue(undefined)
    await act(async () => {
      view = renderElement(createElement(BoardViews, {
        bundle: zhBundle(), canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(),
        onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(),
        onActiveViewChange: vi.fn(), onPatchCard, onPatchCardsBatch,
        onAddGroupOption: vi.fn().mockResolvedValue(undefined),
        onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(),
        onRefresh: vi.fn().mockResolvedValue(undefined),
      }))
    })
    const expander = view.container.querySelector<HTMLButtonElement>(`[data-project-card="p"] button[aria-label="${t('project.card.expand_subtasks')}"]`)!
    await act(async () => { expander.click() })
    const child = view.container.querySelector<HTMLButtonElement>('[data-project-card="k2"] .pv-check')!
    await act(async () => { child.click() })
    expect(onPatchCardsBatch).toHaveBeenCalledTimes(1)
    expect(onPatchCardsBatch.mock.calls[0]![0]).toEqual([
      { id: 'k2', patch: { values: { ps: 'done' } } },
      { id: 'p', patch: { values: { ps: 'done' } } },
    ])
    expect(onPatchCard).not.toHaveBeenCalled()
  })

  it('offers no tick at all on a board that cannot store one', async () => {
    const base = zhBundle()
    base.properties = [{ id: 'pt', name: 'Notes', type: 'text', options: [] }]
    await act(async () => {
      view = renderElement(createElement(BoardViews, {
        bundle: base, canEdit: true, onDeleteCard: vi.fn(), onCreateView: vi.fn(), onOpenCard: vi.fn(),
        onPatchView: vi.fn().mockResolvedValue(undefined), onDeleteView: vi.fn(), onDuplicateView: vi.fn(),
        onActiveViewChange: vi.fn(), onPatchCard: vi.fn(), onAddGroupOption: vi.fn().mockResolvedValue(undefined),
        onRenameGroupOption: vi.fn().mockResolvedValue(undefined), onSetGroupOptionColor: vi.fn().mockResolvedValue(undefined), onCardCreated: vi.fn(),
        onRefresh: vi.fn().mockResolvedValue(undefined),
      }))
    })
    expect(view.container.querySelector<HTMLButtonElement>('.pv-check')!.disabled).toBe(true)
  })
})

describe('the account default view', () => {
  it('lets the account copy win over a browser-only last view', async () => {
    localStorage.setItem('inkstone.project.lastView.b1', 'v1')
    vi.mocked(api.fetchBoardDefaultView).mockResolvedValueOnce('v2')
    await mount()
    await act(async () => { await Promise.resolve() })
    expect(view.container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Board')
    expect(api.saveBoardDefaultView).not.toHaveBeenCalled()
  })

  it('writes a picked view to the account as well as the browser', async () => {
    await mount()
    const boardTab = [...view.container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Board')!
    await act(async () => { boardTab.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
    await act(async () => { await Promise.resolve() })
    expect(api.saveBoardDefaultView).toHaveBeenCalledWith('b1', 'v2')
    expect(localStorage.getItem('inkstone.project.lastView.b1')).toBe('v2')
  })
})

describe('naming people on a card', () => {
  it('draws the assignee chip by account name on the board', async () => {
    const base = bundle()
    base.properties = [...base.properties, { id: 'pp', name: 'Assignee', type: 'person', options: [] }]
    base.cards = [{ ...base.cards[0]!, values: { ps: 'o1', pp: 'u9' } }]
    base.people = { u9: { id: 'u9', name: 'Ada', avatarUrl: '' } }
    base.views = [base.views[1]!]
    await mount(base)
    const chip = view.container.querySelector('[data-card-properties="c1"]')
    expect(chip, 'the board drew no property chips').not.toBeNull()
    expect(chip!.textContent).toContain('Ada')
    expect(chip!.textContent).not.toContain('u9')
  })
})
