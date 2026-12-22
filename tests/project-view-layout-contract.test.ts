import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/client/styles/project-views.css', 'utf8')
const table = readFileSync('src/client/features/project/views/TableView.tsx', 'utf8')
const sprint = readFileSync('src/client/features/project/views/SprintView.tsx', 'utf8')
const workload = readFileSync('src/client/features/project/WorkloadPage.tsx', 'utf8')
const overlay = readFileSync('src/client/components/overlay-menu.tsx', 'utf8')
const overlayBarrel = readFileSync('src/client/components/overlay.tsx', 'utf8')

describe('project view layout contracts', () => {
  it('bounds the sticky table title column so long titles cannot cover the canvas', () => {
    const rule = css.match(/\.pv-table-title\s*\{([^}]+)\}/s)?.[1] ?? ''
    expect(rule).toContain('width: clamp(200px, 32vw, 420px)')
    expect(rule).toContain('max-width: clamp(200px, 32vw, 420px)')
    expect(rule).toContain('overflow: hidden')
    expect(table).toContain('flex min-w-0 max-w-full items-center gap-1')
  })

  it('gives sprint content its own vertical scroll region', () => {
    expect(sprint).toContain('min-h-0 flex-1 space-y-3 overflow-y-auto p-3')
  })

  it('lets the workload range controls wrap inside narrow headers', () => {
    expect(workload).toContain('ml-auto flex max-w-full flex-wrap items-center gap-1')
    expect(workload).toContain('min-w-0 text-center text-[length:var(--text-12)]')
  })

  it('repositions open menus when the viewport changes', () => {
    expect(overlayBarrel).toContain("export * from './overlay-menu'")
    expect(overlay).toContain("window.addEventListener('orientationchange', reposition)")
    expect(overlay).toContain('searchable, viewportRevision]')
  })
})
