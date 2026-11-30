import { describe, expect, it } from 'vitest'
import { computeNotesShellLayout } from './notes-shell-layout'

const base = {
  width: 1440,
  navVisible: true,
  navWidth: 196,
  listRequested: true,
  listWidth: 260,
  assistantRequested: true,
  assistantWidth: 380,
  splitRequested: false,
  isDesktop: true,
}

describe('notes shell responsive layout', () => {
  it('keeps every column when the workspace still has room', () => {
    expect(computeNotesShellLayout(base)).toEqual({
      showList: true,
      showAssistant: true,
      showWorkspaceSplit: false,
      workspaceWidth: 604,
    })
  })

  it('drops the assistant before the list at narrow desktop widths', () => {
    expect(computeNotesShellLayout({ ...base, width: 900 })).toMatchObject({
      showList: true,
      showAssistant: false,
      workspaceWidth: 444,
    })
  })

  it('drops the assistant first when a split workspace needs room', () => {
    expect(computeNotesShellLayout({ ...base, width: 1280, splitRequested: true })).toMatchObject({
      showList: true,
      showAssistant: false,
      showWorkspaceSplit: true,
      workspaceWidth: 824,
    })
  })

  it('does not reserve split-workspace width on a form factor that cannot show it', () => {
    expect(computeNotesShellLayout({
      ...base,
      width: 1024,
      navVisible: false,
      assistantRequested: false,
      splitRequested: true,
      isDesktop: false,
    })).toMatchObject({
      showList: true,
      showAssistant: false,
      showWorkspaceSplit: false,
      workspaceWidth: 764,
    })
  })

  it('never reports a split when fixed columns would leave a zero-width pane', () => {
    expect(computeNotesShellLayout({
      ...base,
      width: 1024,
      navWidth: 380,
      listWidth: 520,
      assistantWidth: 680,
      splitRequested: true,
    })).toMatchObject({
      showList: false,
      showAssistant: false,
      showWorkspaceSplit: false,
      workspaceWidth: 644,
    })
  })
})
