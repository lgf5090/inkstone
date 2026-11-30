// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_BACKUP_STATE, type NavBackupConfig } from '../src/shared/nav/model'
import { navApi } from '../src/client/features/nav/api'
import { NavBackupModal } from '../src/client/features/nav/NavBackupPanel'
import { useUi } from '../src/client/store/ui'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const CONFIGURED: NavBackupConfig = {
  ...DEFAULT_NAV_BACKUP_STATE,
  url: 'https://dav.example.com/root',
  username: 'alice',
  hasPassword: true,
  schedule: 'daily',
  retention: 14,
  lastRunAt: Date.now() - 60 * 60_000,
  lastStatus: 'success',
  lastFilename: 'inkstone-nav-backup_2026-01-01_00-00-00.json',
  history: ['inkstone-nav-backup_2026-01-01_00-00-00.json'],
}

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function inputValue(element: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function selectValue(element: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  act(() => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(navApi, 'webdavBackups').mockResolvedValue({ versions: [{ filename: CONFIGURED.lastFilename!, createdAt: 1 }] })
  useUi.setState({ toasts: [] })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('NavBackupModal', () => {
  it('shows a saved target without a password field and saves schedule changes', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue(CONFIGURED)
    const save = vi.spyOn(navApi, 'saveBackupConfig').mockResolvedValue({ ...CONFIGURED, schedule: 'weekly' })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()

    expect(document.body.textContent).toContain('https://dav.example.com/root')
    expect(document.body.textContent).toContain(t('nav.backup.last_success'))
    expect(document.querySelector('input[type="password"]')).toBeNull()

    const frequency = document.querySelector(`select[aria-label="${t('nav.backup.frequency')}"]`) as HTMLSelectElement | null
    if (!frequency) throw new Error('No frequency select')
    selectValue(frequency, 'weekly')
    await flush()
    expect(save).toHaveBeenCalledWith({ schedule: 'weekly' })
  })

  it('asks for a password only when editing or setting up', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue(CONFIGURED)
    const save = vi.spyOn(navApi, 'saveBackupConfig').mockResolvedValue(CONFIGURED)
    vi.spyOn(navApi, 'webdavBackup').mockResolvedValue({ ok: true, filename: 'backup.json', verified: true })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()

    const edit = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('nav.edit')}"]`)
    if (!edit) throw new Error('No edit button')
    act(() => edit.click())
    await flush()

    const password = document.querySelector<HTMLInputElement>('input[type="password"]')
    if (!password) throw new Error('No password field while editing')
    expect(password.placeholder).toBe(t('nav.backup.password_saved'))
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(password, 'new-password')
      password.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.save'))
    if (!saveButton) throw new Error('No save button')
    act(() => saveButton.click())
    await flush()
    expect(save).toHaveBeenCalledWith({
      url: 'https://dav.example.com/root',
      username: 'alice',
      password: 'new-password',
    })

    const back = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.backup.now'))
    if (!back) throw new Error('No backup button')
    act(() => back.click())
    await flush()
    expect(navApi.webdavBackup).toHaveBeenCalledWith({ timestamped: true }, [])
  })

  it('does not report backup success when the follow-up refresh fails', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValueOnce(CONFIGURED).mockRejectedValueOnce(new Error('refresh failed'))
    vi.spyOn(navApi, 'webdavBackup').mockResolvedValue({ ok: true, filename: 'backup.json', verified: true })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()
    const backup = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.backup.now'))
    if (!backup) throw new Error('No backup button')
    act(() => backup.click())
    await flush()
    expect(document.body.textContent).toContain('refresh failed')
    expect(document.body.textContent).not.toContain(t('nav.backup.backup_ok', { name: 'backup.json' }))
  })

  it('lists remote versions, refreshes them and keeps an explicit selection', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue(CONFIGURED)
    const older = 'inkstone-nav-backup_2025-12-31_00-00-00.json'
    const latest = 'inkstone-nav-backup_2026-01-02_00-00-00.json'
    const list = vi.spyOn(navApi, 'webdavBackups').mockResolvedValue({
      versions: [{ filename: CONFIGURED.lastFilename!, createdAt: 1 }, { filename: older, createdAt: 0 }],
    })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()

    const select = document.querySelector(`select[aria-label="${t('nav.backup.restore_hint')}"]`) as HTMLSelectElement | null
    if (!select) throw new Error('No backup version select')
    expect([...select.options].map((option) => option.value)).toEqual(['', CONFIGURED.lastFilename, older])
    selectValue(select, older)
    expect(select.value).toBe(older)

    list.mockResolvedValue({ versions: [{ filename: latest, createdAt: 2 }, { filename: older, createdAt: 0 }] })
    const refresh = document.querySelector<HTMLButtonElement>(`button[aria-label="${t('nav.refresh')}"]`)
    if (!refresh) throw new Error('No refresh versions button')
    act(() => refresh.click())
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    expect([...select.options].map((option) => option.value)).toEqual(['', latest, older])
    expect(select.value).toBe(older)
  })

  it('shows a visible version-list failure and retries it', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue(CONFIGURED)
    const list = vi.spyOn(navApi, 'webdavBackups')
      .mockRejectedValueOnce(new Error('listing failed'))
      .mockResolvedValueOnce({ versions: [{ filename: CONFIGURED.lastFilename!, createdAt: 1 }] })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('listing failed')

    const retry = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.retry'))
    if (!retry) throw new Error('No retry versions button')
    act(() => retry.click())
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it('lists remote versions with temporary credentials when no target is stored', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue({ ...DEFAULT_NAV_BACKUP_STATE, url: '', username: '', hasPassword: false })
    const list = vi.spyOn(navApi, 'webdavBackups').mockResolvedValue({ versions: [{ filename: CONFIGURED.lastFilename!, createdAt: 1 }] })
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()

    const url = document.querySelector<HTMLInputElement>('input[placeholder="https://dav.example.com/root"]')!
    const username = document.querySelector<HTMLInputElement>('input[autocomplete="username"]')!
    const password = document.querySelector<HTMLInputElement>('input[autocomplete="current-password"]')!
    inputValue(url, 'https://dav.example.com/root')
    inputValue(username, 'alice')
    inputValue(password, 'one-time-password')
    const listButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.backup.list_versions'))
    if (!listButton) throw new Error('No list versions button')
    act(() => listButton.click())
    await flush()

    expect(list).toHaveBeenCalledWith({ url: 'https://dav.example.com/root', username: 'alice', password: 'one-time-password' })
    expect((document.querySelector(`select[aria-label="${t('nav.backup.restore_hint')}"]`) as HTMLSelectElement | null)?.value).toBe('')
  })

  it('starts with a setup form when no target exists', async () => {
    vi.spyOn(navApi, 'backupConfig').mockResolvedValue({ ...DEFAULT_NAV_BACKUP_STATE, url: '', username: '', hasPassword: false })
    const save = vi.spyOn(navApi, 'saveBackupConfig').mockResolvedValue(CONFIGURED)
    rendered = renderElement(<NavBackupModal open onClose={vi.fn()} />)
    await flush()

    const url = document.querySelector<HTMLInputElement>('input[placeholder="https://dav.example.com/"]')
    const username = document.querySelector<HTMLInputElement>('input[autocomplete="username"]')
    const password = document.querySelector<HTMLInputElement>('input[type="password"]')
    if (!url || !username || !password) throw new Error('Setup fields missing')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      setter?.call(url, 'https://dav.example.com/root')
      url.dispatchEvent(new Event('input', { bubbles: true }))
      setter?.call(username, 'alice')
      username.dispatchEvent(new Event('input', { bubbles: true }))
      setter?.call(password, 'dav-password')
      password.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === t('nav.save'))
    if (!saveButton) throw new Error('No save button')
    act(() => saveButton.click())
    await flush()
    expect(save).toHaveBeenCalledWith({
      url: 'https://dav.example.com/root',
      username: 'alice',
      password: 'dav-password',
    })
  })
})
