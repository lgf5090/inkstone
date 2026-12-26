import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

describe('notes app responsive UI contracts', () => {
  it('keeps attachment navigation and details as overlays instead of fixed columns on mobile', () => {
    const hub = read('src/client/features/attachment-hub/attachment-hub-modal/index.tsx')
    const inspector = read('src/client/features/attachment-hub/attachment-inspector.tsx')
    expect(hub).toContain('hidden md:flex')
    expect(hub).toContain('md:static md:z-auto')
    expect(hub).toContain('onOpenSidebar')
    expect(inspector).toContain('absolute inset-y-0 right-0')
    expect(inspector).toContain('md:static md:z-auto md:w-75')
  })

  it('gives mobile attachment layers their own focus and escape scope', () => {
    const hub = read('src/client/features/attachment-hub/attachment-hub-modal/index.tsx')
    expect(hub).toContain('useDialogFocus(sidebarLayerOpen, sidebarRef)')
    expect(hub).toContain('useDialogFocus(inspectorLayerOpen, inspectorRef)')
    expect(hub).toContain('useEscape(sidebarLayerOpen, () => setMobileSidebarOpen(false))')
    expect(hub).toContain('useEscape(inspectorLayerOpen, () => hub.setActiveFile(null))')
  })

  it('raises folder pickers above the attachment modal scrim', () => {
    const hub = read('src/client/features/attachment-hub/attachment-hub-modal/index.tsx')
    const sidebar = read('src/client/features/attachment-hub/attachment-hub-sidebar/sidebar.tsx')
    expect(hub).toContain('zIndex={Z_INDEX.picker}')
    expect(sidebar).toContain('zIndex={Z_INDEX.picker}')
  })

  it('lets batch actions wrap inside a bounded note-list bar', () => {
    const list = read('src/client/features/list/NoteList.tsx') + read('src/client/features/list/NoteListRows.tsx')
    const hub = read('src/client/features/attachment-hub/attachment-batch-bar.tsx')
    expect(list).toContain('max-w-[calc(100%-1rem)]')
    expect(list).toContain('overflow-x-auto')
    expect(hub).toContain('flex-wrap')
    expect(hub).toContain('max-w-[40rem]')
  })

  it('bounds the selection toolbar and exposes icon-only mobile actions by name', () => {
    const bar = read('src/client/features/workspace/EditorSelectionBar.tsx')
    expect(bar).toContain('max-w-[calc(100vw-1rem)]')
    expect(bar).toContain('window.innerWidth - barWidth - 8')
    expect(bar).toContain('selection.rect.top - barHeight - 8')
    expect(bar).toContain('aria-label={t(label)}')
    expect(bar).toContain('hidden sm:inline')
  })

  it('gives the command palette a bounded flex column with a shrinking result list', () => {
    const palette = read('src/client/features/command/CommandPalette.tsx')
    expect(palette).toContain('md:items-center md:px-4 md:py-4')
    expect(palette).toContain('md:h-[min(36rem,calc(var(--app-viewport-height,100dvh)-4rem))]')
    expect(palette).toContain('min-h-0 flex-1 overflow-y-auto')
    expect(palette).not.toContain('md:max-h-[54vh] md:flex-none')
  })

  it('keeps attachment toolbar controls on the shared small-button height scale', () => {
    const toolbar = read('src/client/features/attachment-hub/attachment-hub-toolbar.tsx')
    expect(toolbar).toContain('h-9 w-full')
    expect(toolbar).toContain('md:h-7')
    expect(toolbar).toContain('size="md"')
  })

  it('aligns backup target icon actions with the adjacent small button', () => {
    const backup = read('src/client/features/settings/BackupSettings.tsx')
    expect(backup).toContain('label={t("common.edit")} size="md"')
    expect(backup).toContain('label={t("common.delete")} size="md"')
  })

  it('hovers cards cannot cover an open modal', () => {
    const css = read('src/client/styles/ui-primitives.css')
    expect(css).toContain('body:has([aria-modal="true"]) [data-hover-card]')
    expect(css).toContain('visibility: hidden')
  })

  it('keeps notes hit targets at or above the 24px minimum on desktop and 36px on touch', () => {
    const outline = read('src/client/features/preview/Outline.tsx')
    const list = read('src/client/features/list/NoteListRows.tsx')
    const folderRow = read('src/client/features/sidebar/FolderRow.tsx')
    const virtualTree = read('src/client/features/sidebar/virtual-tree.tsx')
    const properties = read('src/client/features/preview/NoteProperties.tsx')
    const rail = read('src/client/features/shell/AppRail.tsx')
    expect(outline).toContain('const CHEVRON_SLOT = 24')
    expect(outline).toContain('size-6 shrink-0 items-center justify-center')
    expect(outline).toContain('h-6 min-w-6 rounded')
    expect(list).toContain('useCanHover')
    expect(list).toContain('inline-flex size-6 shrink-0 items-center justify-center')
    expect(list).toContain("canHover && 'opacity-0 transition-opacity focus-visible:opacity-100 group-hover/tags:opacity-100'")
    expect(folderRow).toContain("touch ? 'size-9' : 'size-8 md:size-6'")
    expect(virtualTree).toContain("touch ? 'size-9' : 'size-8 md:size-6'")
    expect(properties).toContain('flex size-6 shrink-0 items-center justify-center')
    expect(rail).toContain("canHover ? 'flex size-9 shrink-0 items-center justify-center rounded-[var(--r-md)] md:size-8' : 'flex size-11")
  })

  it('gives tablet and mobile note rows a visible actions trigger and a long-press menu', () => {
    const list = read('src/client/features/list/NoteList.tsx') + read('src/client/features/list/NoteListRows.tsx')
    // Desktop keeps hover quick actions; every narrower breakpoint shows the "more" button and can
    // open the same menu with a held press, since touch tablets have neither hover nor right-click.
    expect(list).toContain("{breakpoint !== 'desktop' && (<Tooltip label={t(\"common.more_actions\")} side=\"left\">")
    expect(list).toContain('const longPress = useLongPress((point) => {')
    expect(list).toContain('menu.openAt(point);')
    expect(list).toContain('...longPress.handlers')
    expect(list).not.toContain('md:pr-[68px]')
    expect(list).toContain("breakpoint === 'desktop' ? 'pr-[68px]' : 'pr-11'")
  })
})
