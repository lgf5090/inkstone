// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { AccountsView } from '../src/client/features/development/github/components/AccountsView'
import { GistImportDialog } from '../src/client/features/development/github/components/GistDialogs'
import { MirrorDialog } from '../src/client/features/development/github/components/MirrorDialog'
import { RepoImportDialog } from '../src/client/features/development/github/components/RepoImportDialog'
import { TagColorPicker } from '../src/client/features/development/github/components/TagColorPicker'
import { TagManager } from '../src/client/features/development/github/components/TagManager'
import { TrackAppDialog } from '../src/client/features/development/github/components/TrackAppDialog'

function typeValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
    .find((entry) => (entry.textContent ?? '').trim() === label || entry.getAttribute('aria-label') === label)
  expect(found).toBeTruthy()
  return found!
}

function expectErrorAssociation(input: HTMLInputElement): void {
  expect(input.getAttribute('aria-invalid')).toBe('true')
  const errorId = input.getAttribute('aria-describedby')
  expect(errorId).toBeTruthy()
  expect(document.getElementById(errorId!)?.getAttribute('role')).toBe('alert')
}

describe('GitHub dialog accessibility', () => {
  let rendered: RenderedElement | null = null

  beforeEach(async () => {
    await initI18n()
  })

  afterEach(() => {
    rendered?.unmount()
    rendered = null
    vi.unstubAllGlobals()
  })

  it('associates an account token failure and announces success', async () => {
    const account = { id: 'a1', username: 'octo', avatarUrl: '', gistScope: true, createdAt: 1, updatedAt: 1 }
    const onAdd = vi.fn()
      .mockRejectedValueOnce(new Error('token rejected'))
      .mockResolvedValueOnce(account)
    rendered = renderElement(
      <AccountsView accounts={[]} activeAccountId={null} onSetActive={() => undefined} onAdd={onAdd} onDelete={async () => undefined} />,
    )
    const input = document.querySelector<HTMLInputElement>('#github-account-token')!
    typeValue(input, 'token')
    await act(async () => { button(t('development.github.accounts.add')).click() })
    expectErrorAssociation(input)

    await act(async () => { button(t('development.github.accounts.add')).click() })
    expect(document.querySelector('[role="status"]')?.textContent).toContain(t('development.github.accounts.added_plain'))
  })

  it('associates an invalid mirror URL with its field', () => {
    const onSave = vi.fn()
    rendered = renderElement(
      <MirrorDialog
        open
        onClose={() => undefined}
        mirrors={[{ id: 'github', name: 'GitHub', url: '', enabled: true, createdAt: 0 }]}
        currentMirrorId="github"
        onSave={onSave}
        onCurrentChange={() => undefined}
        onProbe={async () => []}
      />,
    )
    const inputs = document.body.querySelectorAll<HTMLInputElement>('[role="dialog"] input')
    typeValue(inputs[0]!, 'Mirror')
    typeValue(inputs[1]!, 'file:///tmp/mirror')
    act(() => button(t('development.github.mirrors.add')).click())
    expectErrorAssociation(inputs[1]!)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('associates repository import errors with the address field', () => {
    rendered = renderElement(<RepoImportDialog open onClose={() => undefined} onImport={() => undefined} />)
    const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!
    typeValue(input, 'not-a-repository')
    act(() => button(t('development.github.repos.import_repo')).click())
    expectErrorAssociation(input)
  })

  it('associates gist import errors with the URL field', () => {
    rendered = renderElement(<GistImportDialog open onClose={() => undefined} onImport={() => undefined} />)
    const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input')!
    typeValue(input, 'not-a-gist')
    act(() => button(t('development.github.gists.import')).click())
    expectErrorAssociation(input)
  })

  it('associates an invalid custom tag color with its field', () => {
    rendered = renderElement(<TagColorPicker value="#64748b" onChange={() => undefined} />)
    const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${t('development.github.tags.custom_color_value')}"]:not([type="color"])`)!
    typeValue(input, '#12')
    expectErrorAssociation(input)
  })

  it('associates a duplicate tag name with its field', () => {
    rendered = renderElement(
      <TagManager
        open
        onClose={() => undefined}
        tags={[{ id: 't1', name: 'Existing', color: '#64748b', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 }]}
        title="Tags"
        onAdd={() => undefined}
        onUpdate={() => undefined}
        onDelete={() => undefined}
      />,
    )
    const input = document.body.querySelector<HTMLInputElement>(`input[aria-label="${t('development.github.tags.name_placeholder')}"]`)!
    typeValue(input, 'existing')
    expectErrorAssociation(input)
  })

  it('prevents duplicate tracked-app submissions while saving', async () => {
    let release: ((saved: boolean) => void) | undefined
    const onSubmit = vi.fn(() => new Promise<boolean>((resolve) => { release = resolve }))
    const repo = {
      id: 1, name: 'app', fullName: 'octo/app', url: 'https://github.com/octo/app', description: null,
      homepage: null, owner: { login: 'octo', avatarUrl: '' }, language: null, stargazersCount: 0,
      forksCount: 0, openIssuesCount: 0, topics: [], license: null, isArchived: false,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', defaultBranch: 'main', size: 0,
    }
    rendered = renderElement(
      <TrackAppDialog open repo={repo} release={null} onClose={() => undefined} onSubmit={onSubmit} />,
    )
    const save = button(t('common.save'))
    act(() => {
      save.click()
      save.click()
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(save.disabled).toBe(true)
    expect(button(t('common.cancel')).disabled).toBe(true)
    await act(async () => { release?.(false) })
    expect(save.disabled).toBe(false)
  })
})
