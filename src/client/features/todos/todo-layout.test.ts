import { describe, expect, it } from 'vitest'
import { todoSidebarVisible } from './todo-layout'

describe('todoSidebarVisible', () => {
  it('keeps the sidebar on a roomy desktop with the assistant open', () => {
    expect(todoSidebarVisible({ wide: true, sidebarOpen: true, assistantDockOpen: true, roomy: true })).toBe(true)
  })

  it('hides the sidebar on a compact desktop with the assistant open', () => {
    expect(todoSidebarVisible({ wide: true, sidebarOpen: true, assistantDockOpen: true, roomy: false })).toBe(false)
  })

  it('restores the sidebar when the assistant closes', () => {
    expect(todoSidebarVisible({ wide: true, sidebarOpen: true, assistantDockOpen: false, roomy: false })).toBe(true)
  })

  it('respects the reader closing the sidebar', () => {
    expect(todoSidebarVisible({ wide: true, sidebarOpen: false, assistantDockOpen: false, roomy: true })).toBe(false)
  })

  it('never draws the desktop sidebar on a phone', () => {
    expect(todoSidebarVisible({ wide: false, sidebarOpen: true, assistantDockOpen: false, roomy: false })).toBe(false)
  })
})
