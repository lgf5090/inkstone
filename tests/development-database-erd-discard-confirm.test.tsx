// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { initI18n, setLocale, t } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { useStudioDiscardConfirm } from '../src/client/features/development/database/useStudioDiscardConfirm'
import { useStudioTabActions } from '../src/client/features/development/database/useStudioTabActions'
import type { QueryDraftState } from '../src/client/features/development/database/QueryTab'
import type { StudioTabState } from '../src/client/features/development/database/studio-app-support'

const confirm = vi.hoisted(() => vi.fn())

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm,
}))

interface WorkspaceApi {
  closeTab: (id: string) => void
  confirmDiscardLocal: () => Promise<boolean>
  tabs: StudioTabState[]
  dirtyTabs: Record<string, boolean>
}

function Workspace({ initialTabs, initialDirty, api }: {
  initialTabs: StudioTabState[]
  initialDirty: Record<string, boolean>
  api: { current: WorkspaceApi | null }
}) {
  const [tabs, setTabs] = useState(initialTabs)
  const [activeTabId, setActiveTabId] = useState(initialTabs[0]?.id ?? '')
  const [dirtyTabs, setDirtyTabs] = useState(initialDirty)
  const queryDraftsRef = useRef<Record<string, QueryDraftState>>({})
  const { confirmDiscardTab, confirmDiscardLocal } = useStudioDiscardConfirm({
    tabs,
    dirtyTabs,
    queryDraftsRef,
    selection: { kind: 'saved', id: 'conn-1' },
    localDirty: false,
  })
  const { closeTab } = useStudioTabActions({
    tabs,
    activeTabId,
    setTabs,
    setActiveTabId,
    isSmall: false,
    setMobileSidebarOpen: () => {},
    setMenuOpen: () => {},
    cancelPendingDraft: () => {},
    clearQueryDraft: () => {},
    setTabDirty: (id, dirty) => setDirtyTabs((current) => ({ ...current, [id]: dirty })),
    confirmDiscardTab,
  })
  api.current = { closeTab, confirmDiscardLocal, tabs, dirtyTabs }
  return null
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve()
  })
}

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  confirm.mockReset()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('database studio ERD discard confirmation', () => {
  it('confirms a dirty ERD tab once, keeps it on reject, and closes it on accept', async () => {
    const api: { current: WorkspaceApi | null } = { current: null }
    const view = renderElement(
      <Workspace initialTabs={[{ id: 'erd-1', kind: 'erd' }]} initialDirty={{ 'erd-1': true }} api={api} />,
    )
    confirm.mockResolvedValueOnce(false)
    act(() => { api.current!.closeTab('erd-1') })
    await settle()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: t('development.database.diagram.discard_title'),
      confirmLabel: t('development.database.diagram.exit'),
    }))
    expect(api.current!.tabs.map((tab) => tab.id)).toEqual(['erd-1'])

    confirm.mockResolvedValueOnce(true)
    act(() => { api.current!.closeTab('erd-1') })
    await settle()
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(api.current!.tabs.some((tab) => tab.id === 'erd-1')).toBe(false)
    expect(api.current!.dirtyTabs['erd-1']).toBe(false)
    view.unmount()
  })

  it('closes a clean ERD tab without confirmation', async () => {
    const api: { current: WorkspaceApi | null } = { current: null }
    const view = renderElement(
      <Workspace initialTabs={[{ id: 'erd-1', kind: 'erd' }]} initialDirty={{}} api={api} />,
    )
    act(() => { api.current!.closeTab('erd-1') })
    await settle()
    expect(confirm).not.toHaveBeenCalled()
    expect(api.current!.tabs.some((tab) => tab.id === 'erd-1')).toBe(false)
    view.unmount()
  })

  it('asks only once when switching away from a dirty ERD tab', async () => {
    const api: { current: WorkspaceApi | null } = { current: null }
    const view = renderElement(
      <Workspace initialTabs={[{ id: 'erd-1', kind: 'erd' }]} initialDirty={{ 'erd-1': true }} api={api} />,
    )
    confirm.mockResolvedValueOnce(true)
    let result = false
    await act(async () => { result = await api.current!.confirmDiscardLocal() })
    expect(result).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: t('development.database.diagram.discard_title'),
    }))
    view.unmount()
  })
})