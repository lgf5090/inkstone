import { afterEach, describe, expect, it, vi } from 'vitest'
import { SaveSettingsSchema } from '@shared/tools/password/schemas'
import { passwordApi } from './api'

type Captured = { url: string; body: Record<string, unknown> | undefined; headers: Record<string, string> }

// The UI tests mock `passwordApi` wholesale, so a wire-shape mistake ships green. These tests assert
// the bytes that actually leave the browser.
function captureRequests(): Captured[] {
  const captured: Captured[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
      captured.push({
        url: String(url),
        body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
        headers: init?.headers ?? {},
      })
      return { ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }
    }),
  )
  return captured
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('passwordApi wire contracts', () => {
  it('sends only the settings fields it was given', async () => {
    const captured = captureRequests()

    await passwordApi.saveSettings({ autoLockMinutes: 15 })

    expect(captured).toHaveLength(1)
    expect(captured[0]!.body).toEqual({ autoLockMinutes: 15 })
    expect(SaveSettingsSchema.parse(captured[0]!.body)).toEqual({ autoLockMinutes: 15 })
  })

  it('omits absent settings instead of writing an empty value', async () => {
    const captured = captureRequests()

    await passwordApi.saveSettings({ autoLockMinutes: 30 })

    expect(captured[0]!.body).toEqual({ autoLockMinutes: 30 })
  })

  it('asks for a fresh confirmation token with the master password', async () => {
    const captured = captureRequests()

    await passwordApi.reauth('master-pass', 'backup-restore', 'backup-7')

    expect(captured[0]!.url).toContain('/api/tools/password/vault/re-auth')
    expect(captured[0]!.body).toEqual({
      password: 'master-pass',
      action: 'backup-restore',
      targetId: 'backup-7',
    })
  })

  it('carries the confirmation token on every destructive call', async () => {
    const captured = captureRequests()

    await passwordApi.wipeVault('token-1')
    await passwordApi.restoreBackup('backup-1', 'token-2')
    await passwordApi.deleteBackup('backup-2', 'token-3')

    expect(captured.map((call) => call.headers['X-Inkstone-Confirm'])).toEqual([
      'token-1',
      'token-2',
      'token-3',
    ])
    expect(captured[1]!.url).toContain('/backups/backup-1/restore')
    expect(captured[2]!.url).toContain('/backups/backup-2')
  })

  it('unwraps the API error object into a message and a code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({
          error: { code: 'reauth_required', message: 'Enter the master password again' },
        }),
      })),
    )

    await expect(passwordApi.wipeVault('stale')).rejects.toMatchObject({
      name: 'PasswordApiError',
      message: 'Enter the master password again',
      code: 'reauth_required',
      status: 401,
    })
  })

  it('walks every cursor page until the vault is complete', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url))
        const isFirst = !url.includes('cursor=')
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: isFirst
              ? { items: [{ id: 'a-1' }], nextCursor: 'cursor-1' }
              : { items: [{ id: 'a-2' }], nextCursor: null },
          }),
        }
      }),
    )

    const accounts = await passwordApi.getAllAccounts()

    expect(accounts.map((account) => account.id)).toEqual(['a-1', 'a-2'])
    expect(urls).toHaveLength(2)
    expect(urls[0]).toContain('limit=500')
    expect(urls[1]).toContain('cursor=cursor-1')
  })

  it('sends audit offset and restore expectedUpdatedAt in the query string', async () => {
    const captured = captureRequests()

    await passwordApi.getAudit(21, 20)
    await passwordApi.restoreBackup('backup-1', 'token-2', 1700000000000)

    expect(captured[0]!.url).toContain('/audit?limit=21&offset=20')
    expect(captured[1]!.url).toContain('/backups/backup-1/restore?expectedUpdatedAt=1700000000000')
  })
})
