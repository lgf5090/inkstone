// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_ATTACHMENT_TOTAL_MAX_BYTES, EMAIL_BODY_MAX_BYTES, EMAIL_FOLLOW_UP_MAX_MS, EMAIL_LEGACY_SIGNATURE_ID, EMAIL_SIGNATURES_MAX, EMAIL_SIGNATURE_NAME_MAX_CHARS, EMAIL_SIGNATURE_TEXT_MAX_CHARS, EMAIL_SNOOZE_MAX_MS, EMAIL_SUBJECT_MAX_CHARS, EMAIL_THREAD_MAX_MESSAGES, EMAIL_TRASH_RETENTION_MAX_DAYS, EMAIL_TRASH_RETENTION_MIN_DAYS, EMAIL_UNDO_SECONDS_MAX, EMAIL_VACATION_BODY_MAX_CHARS, EMAIL_VACATION_SUBJECT_MAX_CHARS } from '../../src/shared/email/model'
import type { EmailAccount, EmailFolder, EmailListResponse, EmailMailboxStats, EmailMatchResult, EmailMessage, EmailTag } from '../../src/shared/email/model'
import type { EmailFilter } from '../../src/shared/email/rules'
import { SCHEMA_STATEMENTS } from '../../src/worker/db/schema'
import { CredentialVault } from '../../src/worker/durable/credential-vault'
import { claimAutoDraftJobs, createEmailAccount, finishAutoDraftJob, queueAutoDraftJob } from '../../src/worker/email/account-store'
import { applyMailboxMigrations, type SqlExec } from '../../src/worker/email/mailbox-schema'
import { MailboxStore, type EmailData } from '../../src/worker/email/mailbox-store'
import type { AppBindings, Env } from '../../src/worker/env'
import { ApiError, errorResponse } from '../../src/worker/lib/errors'
import { newId } from '../../src/worker/lib/id'
import { emailRoutes } from '../../src/worker/routes/email'
import { getEmailRawMimeMetadata, saveEmailRawMime } from '../../src/worker/email/raw-mime'
import { emailRulesRoutes } from '../../src/worker/routes/email-rules'
import { emailSendRoutes } from '../../src/worker/routes/email-send'
import { sendMcpEmail, sendMcpEmailReply } from '../../src/worker/mcp/email'
import { makeD1 } from '../doubles/d1-sqlite'
import { makeSqlExec } from '../doubles/do-sqlite'
import { fakeEmailMailboxNamespace } from '../doubles/email-mailbox'
import { testBindings, testDurableObjectNamespace, testR2Bucket, type TestR2Bucket } from '../doubles/bindings'
import { seedUser } from '../fixtures/email/harness'

let sqlite: DatabaseSync
let db: D1Database
let store: MailboxStore
let bucket: TestR2Bucket
let env: Env
let userId: string
let userRole: 'owner' | 'member'
let accountId: string

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.use('/api/email/*', async (c, next) => {
    if (userId) {
      c.set('userId', userId)
      c.set('user', {
        id: userId,
        username: 'owner',
        login: 'owner',
        name: 'Owner',
        avatarUrl: '',
        role: userRole,
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })
  instance.route('/api/email', emailSendRoutes)
  instance.route('/api/email', emailRoutes)
  instance.route('/api/email', emailRulesRoutes)
  return instance
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return await app().request(`/api/email${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env)
}

async function callRaw(method: string, path: string, body: string, contentType: string): Promise<Response> {
  return await app().request(`/api/email${path}`, {
    method,
    headers: { 'content-type': contentType },
    body,
  }, env)
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  return (await json<{ error: { code: string; message: string } }>(response)).error
}

function seedMessage(id: string, overrides: Omit<Partial<EmailData>, 'id'> & { folder?: string } = {}): void {
  const { folder = 'inbox', ...data } = overrides
  expect(store.createEmail(folder, {
    id,
    subject: 'Subject',
    sender: 'Alice <alice@example.com>',
    recipient: 'owner@example.com',
    date: 1_700_000_000_000,
    body: '<p>Hello</p>',
    ...data,
  })).toBe(true)
}

async function seedAttachment(input: {
  emailId: string | null
  account?: string | null
  owner?: string
  filename?: string
  mime?: string
  bytes?: Uint8Array
  locked?: number
  sha?: string
}): Promise<string> {
  const id = newId()
  const filename = input.filename ?? 'report.pdf'
  const mime = input.mime ?? 'application/pdf'
  const bytes = input.bytes ?? new TextEncoder().encode('hello attachment bytes')
  const objectKey = `mail/docs/${id}.pdf`
  await bucket.put(objectKey, bytes, {
    httpMetadata: { contentType: mime },
    customMetadata: { sha256: input.sha ?? `sha-${id}` },
  })
  sqlite.prepare(
    `INSERT INTO email_attachments (
       id, user_id, account_id, email_id, filename, mime, size, width, height,
       content_id, disposition, object_key, storage, folder_id, is_starred,
       is_pinned, tags, locked, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'attachment', ?, 'r2', NULL, 0, 0, '[]', ?, ?)`,
  ).run(
    id,
    input.owner ?? userId,
    input.account === undefined ? accountId : input.account,
    input.emailId,
    filename,
    mime,
    bytes.byteLength,
    objectKey,
    input.locked ?? 0,
    Date.now(),
  )
  return id
}

async function seedRaw(messageId: string, bytes = new TextEncoder().encode('Subject: stored\r\n\r\noriginal')) {
  return saveEmailRawMime(env, {
    userId,
    accountId,
    messageId,
    receivedAt: 1_700_000_000_000,
    bytes,
  })
}

function count(sql: string, ...values: Array<string | number | null>): number {
  return Number((sqlite.prepare(sql).get(...values) as { n: number }).n)
}

const vaultStorage = new Map<string, unknown>()

function fakeVaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) { return vaultStorage.get(key) },
      async put(key: string, value: unknown) { vaultStorage.set(key, value) },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      return await fn()
    },
  } as unknown as DurableObjectState
}

function mailboxNamespace(store: MailboxStore): DurableObjectNamespace {
  const base = fakeEmailMailboxNamespace(store)
  return {
    ...base,
    get: ((id: DurableObjectId) => {
      const stub = base.get(id) as unknown as {
        batchUpdate: (
          ids: string[],
          action: Parameters<MailboxStore['batchUpdate']>[1],
          folderId?: string,
        ) => ReturnType<MailboxStore['batchUpdate']>
        undoBatch: (tokens: readonly string[]) => ReturnType<MailboxStore['undoBatch']>
        snoozeEmail: (id: string, until: number) => ReturnType<MailboxStore['snoozeEmail']>
        wakeSnoozed: (now?: number, limit?: number) => string[]
        muteThread: (threadId: string, muted: boolean) => number
        setFollowUp: (id: string, at: number | null) => ReturnType<MailboxStore['setFollowUp']>
      }
      stub.batchUpdate = (ids, action, folderId) => store.batchUpdate(ids, action, folderId)
      stub.undoBatch = (tokens) => store.undoBatch(tokens)
      stub.snoozeEmail = (id: string, until: number) => store.snoozeEmail(id, until)
      stub.wakeSnoozed = (now?: number, limit?: number) => store.wakeSnoozed(now, limit)
      stub.muteThread = (threadId: string, muted: boolean) => store.muteThread(threadId, muted)
      stub.setFollowUp = (id: string, at: number | null) => store.setFollowUp(id, at)
      return stub as unknown as DurableObjectStub
    }) as DurableObjectNamespace['get'],
  } as DurableObjectNamespace
}

function platformLimitedSql(sqlite: DatabaseSync): SqlExec {
  const base = makeSqlExec(sqlite)
  return {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): Iterable<T> {
      if (bindings.length > 100) throw new Error('SQLite accepts at most 100 bind parameters')
      if (/\bLIKE\b/i.test(query)) {
        for (const binding of bindings) {
          if (typeof binding !== 'string' || !binding.startsWith('%') || !binding.endsWith('%')) continue
          if (new TextEncoder().encode(binding).byteLength > 50) {
            throw new Error('SQLite LIKE patterns are limited to 50 UTF-8 bytes')
          }
        }
      }
      return base.exec<T>(query, ...bindings)
    },
  }
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite)
  const sql = platformLimitedSql(sqlite)
  applyMailboxMigrations(sql)
  store = new MailboxStore(sql)
  bucket = testR2Bucket()
  userId = newId()
  userRole = 'owner'
  env = testBindings(db, {
    FILES: bucket,
    EMAIL_MAILBOX: mailboxNamespace(store),
  })
  accountId = (await createEmailAccount(db, {
    userId,
    address: 'owner@example.com',
    displayName: 'Owner',
  })).id
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('email deployment settings', () => {
  it('stores domains, provider and an encrypted Resend key without reading the key back', async () => {
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: mailboxNamespace(store),
      DO_AUTH_KEY: 'test-internal-key',
      CREDENTIAL_VAULT: testDurableObjectNamespace(
        async (request) => await new CredentialVault(fakeVaultState(), env).fetch(request),
      ),
    })
    const patched = await call('PATCH', '/deployment', {
      domains: ['Mail.Example.com'],
      provider: 'resend',
      resendFrom: 'Inkstone <mail@example.com>',
      resendApiKey: 're_live_12345678',
    })
    expect(patched.status).toBe(200)
    const body = await json<Record<string, unknown>>(patched)
    expect(body).toMatchObject({
      domains: ['mail.example.com'],
      provider: 'resend',
      resendFrom: 'Inkstone <mail@example.com>',
      hasResendKey: true,
      resendKeyHint: '5678',
      cloudflareSending: false,
      attachmentsAvailable: true,
    })
    expect(JSON.stringify(body)).not.toContain('re_live_12345678')

    const config = await json<{ domains: string[], sendingAvailable: boolean }>(await call('GET', '/config'))
    expect(config.domains).toContain('mail.example.com')
    expect(config.sendingAvailable).toBe(true)

    const created = await call('POST', '/accounts', { localPart: 'ops', domain: 'mail.example.com' })
    expect(created.status).toBe(201)
    expect((await json<EmailAccount>(created)).address).toBe('ops@mail.example.com')
  })

  it('rejects malformed deployment patches instead of silently clearing settings', async () => {
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: mailboxNamespace(store),
      DO_AUTH_KEY: 'test-internal-key',
      CREDENTIAL_VAULT: testDurableObjectNamespace(
        async (request) => await new CredentialVault(fakeVaultState(), env).fetch(request),
      ),
    })
    await call('PATCH', '/deployment', { domains: ['mail.example.com'] })

    expect((await call('PATCH', '/deployment', { domains: 'mail.example.com' })).status).toBe(400)
    expect((await call('PATCH', '/deployment', { domains: [42] })).status).toBe(400)
    expect((await call('PATCH', '/deployment', { provider: 'smtp' })).status).toBe(400)
    expect((await call('PATCH', '/deployment', { provider: 'resend' })).status).toBe(400)
    expect((await call('PATCH', '/deployment', { resendApiKey: 1234 })).status).toBe(400)

    const current = await json<{ domains: string[], provider: string }>(await call('GET', '/deployment'))
    expect(current.domains).toEqual(['mail.example.com'])
    expect(current.provider).toBe('cloudflare')
  })
})

describe('email route auth and ownership', () => {
  it('rejects anonymous callers and members', async () => {
    userId = ''
    const anonymous = await call('GET', '/accounts')
    expect(anonymous.status).toBe(401)
    expect((await errorOf(anonymous)).code).toBe('unauthenticated')

    userId = newId()
    userRole = 'member'
    const member = await call('GET', '/accounts')
    expect(member.status).toBe(403)
    expect((await errorOf(member)).code).toBe('forbidden')
  })

  it('treats another account as absent', async () => {
    const other = newId()
    userId = other
    const response = await call('GET', `/accounts/${accountId}/folders`)
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe('email_account_not_found')
  })

  it('reports the latest automatic draft attempt without inventing one', async () => {
    const empty = await json<{ status: string | null, reason: string | null }>(
      await call('GET', `/accounts/${accountId}/auto-draft`),
    )
    expect(empty).toEqual({ status: null, reason: null, attempts: 0, updatedAt: null })

    await queueAutoDraftJob(db, { userId, accountId, messageId: 'm1', threadId: null })
    await claimAutoDraftJobs(db)
    await finishAutoDraftJob(db, {
      userId,
      accountId,
      messageId: 'm1',
      status: 'skipped',
      reason: 'injection',
    })
    const after = await json<{ status: string | null, reason: string | null, attempts: number }>(
      await call('GET', `/accounts/${accountId}/auto-draft`),
    )
    expect(after).toMatchObject({ status: 'skipped', reason: 'injection', attempts: 1 })

    userId = newId()
    const other = await call('GET', `/accounts/${accountId}/auto-draft`)
    expect(other.status).toBe(404)
  })
})

describe('email account settings', () => {
  it('saves multiple signatures and their default', async () => {
    const response = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [
          { id: 'work', name: ' Work ', text: 'Ada at work', enabled: true, extra: 'ignored' },
          { id: 'personal', name: 'Personal', text: 'Ada at home' },
        ],
        defaultSignatureId: 'personal',
        signature: { enabled: true, text: 'Legacy signature' },
        autoDraft: false,
        extra: 'ignored',
      },
    })
    expect(response.status).toBe(200)
    const saved = await json<EmailAccount>(response)
    expect(saved.settings.signatures).toEqual([
      { id: 'work', name: 'Work', text: 'Ada at work', enabled: true },
      { id: 'personal', name: 'Personal', text: 'Ada at home', enabled: true },
    ])
    expect(saved.settings.defaultSignatureId).toBe('personal')
    expect(saved.settings.signature).toBeUndefined()
    expect(saved.settings.autoDraft).toBe(false)
    expect(saved.settings).not.toHaveProperty('extra')
  })

  it('merges partial settings without dropping signatures or vacation', async () => {
    const first = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [{ id: 'work', name: 'Work', text: 'Ada at work' }],
        defaultSignatureId: 'work',
        vacation: { enabled: true, start: null, end: null, subject: 'Away', body: 'I am away' },
      },
    })
    expect(first.status).toBe(200)

    const merged = await call('PATCH', `/accounts/${accountId}`, {
      settings: { autoDraft: false },
    })
    expect(merged.status).toBe(200)
    const saved = await json<EmailAccount>(merged)
    expect(saved.settings.signatures).toEqual([{ id: 'work', name: 'Work', text: 'Ada at work', enabled: true }])
    expect(saved.settings.defaultSignatureId).toBe('work')
    expect(saved.settings.vacation).toMatchObject({ enabled: true, subject: 'Away', body: 'I am away' })
    expect(saved.settings.autoDraft).toBe(false)
  })

  it('rejects a stale settings revision without overwriting the newer copy', async () => {
    const initial = await json<EmailAccount>(await call('GET', `/accounts/${accountId}`))
    const first = await call('PATCH', `/accounts/${accountId}`, {
      displayName: 'New owner',
      expectedUpdatedAt: Date.parse(initial.updatedAt),
    })
    expect(first.status).toBe(200)

    const stale = await call('PATCH', `/accounts/${accountId}`, {
      settings: { autoDraft: false },
      expectedUpdatedAt: Date.parse(initial.updatedAt),
    })
    expect(stale.status).toBe(409)
    const current = await json<EmailAccount>(await call('GET', `/accounts/${accountId}`))
    expect(current.displayName).toBe('New owner')
    expect(current.settings.autoDraft).toBeUndefined()
  })

  it('saves the inbox preferences and refuses values outside their range', async () => {
    const saved = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        inbox: {
          threadView: false,
          readOnOpen: 'message',
          undoSeconds: 0,
          trashRetentionDays: 7,
          shortcuts: false,
        },
      },
    })
    expect(saved.status).toBe(200)
    expect((await json<EmailAccount>(saved)).settings.inbox).toEqual({
      threadView: false,
      readOnOpen: 'message',
      undoSeconds: 0,
      trashRetentionDays: 7,
      shortcuts: false,
    })

    for (const inbox of [
      { readOnOpen: 'sometimes' },
      { undoSeconds: EMAIL_UNDO_SECONDS_MAX + 1 },
      { undoSeconds: -1 },
      { trashRetentionDays: EMAIL_TRASH_RETENTION_MIN_DAYS - 1 },
      { trashRetentionDays: EMAIL_TRASH_RETENTION_MAX_DAYS + 1 },
      { threadView: 'yes' },
    ]) {
      const rejected = await call('PATCH', `/accounts/${accountId}`, { settings: { inbox } })
      expect(rejected.status).toBe(400)
      expect((await errorOf(rejected)).code).toBe('email_settings_invalid')
    }
  })

  it('rejects invalid mailbox display names and keeps control characters out of subjects', async () => {
    for (const displayName of ['Bad\r\nName', 'Bad <Name>', '"Unclosed', 'x'.repeat(121), 42]) {
      const rejected = await call('PATCH', `/accounts/${accountId}`, { displayName })
      expect(rejected.status).toBe(400)
    }
    const created = await call('POST', '/accounts', { localPart: 'badname', domain: 'example.com', displayName: 'Bad\r\nName' })
    expect(created.status).toBe(400)

    const rejectedDraft = await call('POST', `/accounts/${accountId}/drafts`, {
      subject: 'Hello\r\nBcc: evil@example.com',
      body: 'Body',
      to: 'alice@example.com',
    })
    expect(rejectedDraft.status).toBe(400)
  })

  it('imports an .eml file into the chosen folder', async () => {
    const eml = [
      'From: "Alice" <alice@example.com>',
      'To: owner@example.com',
      'Subject: Imported hello',
      'Date: Tue, 01 Dec 2026 10:00:00 +0000',
      'Message-ID: <import-1@example.com>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Body of the imported message',
    ].join('\r\n')

    const response = await callRaw('POST', `/accounts/${accountId}/import/eml?folder=archive`, eml, 'message/rfc822')
    expect(response.status).toBe(200)
    const result = await json<{ id: string; folderId: string; attachmentsSkipped: number }>(response)
    expect(result).toMatchObject({ folderId: 'archive', attachmentsSkipped: 0 })
    const stored = store.getEmail(result.id)
    expect(stored).toMatchObject({
      folder_id: 'archive',
      subject: 'Imported hello',
      read: 1,
      message_id: 'import-1@example.com',
    })
    expect(stored?.body).toContain('Body of the imported message')

    const empty = await callRaw('POST', `/accounts/${accountId}/import/eml`, '', 'message/rfc822')
    expect(empty.status).toBe(400)
    const badFolder = await callRaw('POST', `/accounts/${accountId}/import/eml?folder=missing`, eml, 'message/rfc822')
    expect(badFolder.status).toBe(404)
  })

  it('rejects an export year outside the calendar range', async () => {
    expect((await call('GET', `/accounts/${accountId}/export?year=3000`)).status).toBe(400)
    expect((await call('GET', `/accounts/${accountId}/export?year=soon`)).status).toBe(400)
  })

  it('rejects a malformed settings revision', async () => {
    const response = await call('PATCH', `/accounts/${accountId}`, {
      settings: { autoDraft: false },
      expectedUpdatedAt: 'yesterday',
    })
    expect(response.status).toBe(400)
  })

  it('normalizes a legacy signature into one entry', async () => {
    const response = await call('PATCH', `/accounts/${accountId}`, {
      settings: { signature: { enabled: true, text: 'Ada Lovelace' } },
    })
    expect(response.status).toBe(200)
    const saved = await json<EmailAccount>(response)
    expect(saved.settings.signatures).toEqual([{
      id: EMAIL_LEGACY_SIGNATURE_ID,
      name: '',
      text: 'Ada Lovelace',
      enabled: true,
    }])
    expect(saved.settings.defaultSignatureId).toBe(EMAIL_LEGACY_SIGNATURE_ID)
    expect(saved.settings.signature).toBeUndefined()
  })

  it('rejects signature lists that break the settings contract', async () => {
    const tooMany = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: Array.from({ length: EMAIL_SIGNATURES_MAX + 1 }, (_, index) => ({
          id: `s${index}`,
          name: `Signature ${index}`,
          text: 'Text',
        })),
      },
    })
    expect(tooMany.status).toBe(400)
    expect((await errorOf(tooMany)).code).toBe('email_settings_invalid')

    const missingDefault = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [{ id: 'work', name: 'Work', text: 'Ada at work' }],
        defaultSignatureId: 'personal',
      },
    })
    expect(missingDefault.status).toBe(400)
    expect((await errorOf(missingDefault)).code).toBe('email_settings_invalid')

    const duplicateIds = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [
          { id: 'work', name: 'Work', text: 'Ada at work' },
          { id: 'work', name: 'Other', text: 'Ada again' },
        ],
      },
    })
    expect(duplicateIds.status).toBe(400)
    expect((await errorOf(duplicateIds)).code).toBe('email_settings_invalid')

    const longName = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [{ id: 'work', name: 'x'.repeat(EMAIL_SIGNATURE_NAME_MAX_CHARS + 1), text: 'Ada at work' }],
      },
    })
    expect(longName.status).toBe(400)
    expect((await errorOf(longName)).code).toBe('email_settings_invalid')

    const longText = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        signatures: [{ id: 'work', name: 'Work', text: 'x'.repeat(EMAIL_SIGNATURE_TEXT_MAX_CHARS + 1) }],
      },
    })
    expect(longText.status).toBe(400)
    expect((await errorOf(longText)).code).toBe('email_settings_invalid')

    const strayDefault = await call('PATCH', `/accounts/${accountId}`, {
      settings: { defaultSignatureId: 'work' },
    })
    expect(strayDefault.status).toBe(400)
    expect((await errorOf(strayDefault)).code).toBe('email_settings_invalid')
  })

  it('saves a normalized vacation reply window', async () => {
    const start = Date.parse('2026-05-01T09:00:00.000Z')
    const end = Date.parse('2026-05-03T18:30:00.000Z')
    const response = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        vacation: {
          enabled: true,
          start: '2026-05-01T09:00:00.000Z',
          end,
          subject: '  Out of office  ',
          body: 'Back on Monday',
          extra: 'ignored',
        },
      },
    })
    expect(response.status).toBe(200)
    const saved = await json<EmailAccount>(response)
    expect(saved.settings.vacation).toEqual({
      enabled: true,
      start,
      end,
      subject: 'Out of office',
      body: 'Back on Monday',
    })
  })

  it('rejects vacation settings that break the settings contract', async () => {
    const enabledAsText = await call('PATCH', `/accounts/${accountId}`, {
      settings: { vacation: { enabled: 'yes', start: null, end: null, subject: '', body: '' } },
    })
    expect(enabledAsText.status).toBe(400)
    expect((await errorOf(enabledAsText)).code).toBe('email_settings_invalid')

    const longSubject = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        vacation: {
          enabled: true,
          start: null,
          end: null,
          subject: 'x'.repeat(EMAIL_VACATION_SUBJECT_MAX_CHARS + 1),
          body: '',
        },
      },
    })
    expect(longSubject.status).toBe(400)
    expect((await errorOf(longSubject)).code).toBe('email_settings_invalid')

    const longBody = await call('PATCH', `/accounts/${accountId}`, {
      settings: {
        vacation: {
          enabled: true,
          start: null,
          end: null,
          subject: '',
          body: 'x'.repeat(EMAIL_VACATION_BODY_MAX_CHARS + 1),
        },
      },
    })
    expect(longBody.status).toBe(400)
    expect((await errorOf(longBody)).code).toBe('email_settings_invalid')

    const badStart = await call('PATCH', `/accounts/${accountId}`, {
      settings: { vacation: { enabled: true, start: 'tomorrow', end: null, subject: '', body: '' } },
    })
    expect(badStart.status).toBe(400)
    expect((await errorOf(badStart)).code).toBe('email_settings_invalid')

    const reversed = await call('PATCH', `/accounts/${accountId}`, {
      settings: { vacation: { enabled: true, start: 2_000, end: 1_000, subject: '', body: '' } },
    })
    expect(reversed.status).toBe(400)
    expect((await errorOf(reversed)).code).toBe('email_settings_invalid')

    const notAnObject = await call('PATCH', `/accounts/${accountId}`, {
      settings: { vacation: 'on' },
    })
    expect(notAnObject.status).toBe(400)
    expect((await errorOf(notAnObject)).code).toBe('email_settings_invalid')
  })
})

describe('email folders', () => {
  it('creates, renames and lists custom folders', async () => {
    const created = await call('POST', `/accounts/${accountId}/folders`, { name: '项目' })
    expect(created.status).toBe(201)
    const folder = await json<EmailFolder>(created)
    expect(folder).toMatchObject({ name: '项目', isDeletable: true, unreadCount: 0 })

    const renamed = await call('PATCH', `/accounts/${accountId}/folders/${folder.id}`, { name: 'Work' })
    expect(renamed.status).toBe(200)
    expect((await json<EmailFolder>(renamed)).name).toBe('Work')

    const listed = await call('GET', `/accounts/${accountId}/folders`)
    const folders = await json<EmailFolder[]>(listed)
    expect(folders.map((entry) => entry.name)).toContain('Work')
  })

  it('validates folder names and refuses system folders', async () => {
    const reserved = await call('POST', `/accounts/${accountId}/folders`, { name: 'Inbox' })
    expect(reserved.status).toBe(400)
    expect((await errorOf(reserved)).code).toBe('email_folder_reserved')

    const missing = await call('POST', `/accounts/${accountId}/folders`, {})
    expect(missing.status).toBe(400)

    const created = await call('POST', `/accounts/${accountId}/folders`, { name: 'Reports' })
    const duplicate = await call('POST', `/accounts/${accountId}/folders`, { name: 'reports' })
    expect(duplicate.status).toBe(409)
    expect((await errorOf(duplicate)).code).toBe('email_folder_exists')

    const folder = await json<EmailFolder>(created)
    const renameSystem = await call('PATCH', `/accounts/${accountId}/folders/inbox`, { name: 'In' })
    expect(renameSystem.status).toBe(400)
    expect((await errorOf(renameSystem)).code).toBe('email_folder_reserved')
    const deleteSystem = await call('DELETE', `/accounts/${accountId}/folders/inbox`)
    expect(deleteSystem.status).toBe(400)
    expect((await errorOf(deleteSystem)).code).toBe('email_folder_not_deletable')
    expect(folder.id).toBeTruthy()
  })

  it('moves messages to the inbox when a folder is deleted', async () => {
    const folder = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, { name: 'Temporary' }))
    const messageId = newId()
    seedMessage(messageId, { folder: folder.id })

    const response = await call('DELETE', `/accounts/${accountId}/folders/${folder.id}`)
    expect(response.status).toBe(204)
    expect(store.getEmail(messageId)?.folder_id).toBe('inbox')
    const detail = await call('GET', `/accounts/${accountId}/emails/${messageId}`)
    expect(detail.status).toBe(200)
  })

  it('deletes messages and their stored attachments when asked', async () => {
    const folder = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, { name: 'Bulk' }))
    const messageId = newId()
    seedMessage(messageId, { folder: folder.id })
    const attachmentId = await seedAttachment({ emailId: messageId })
    const raw = await seedRaw(messageId)
    const key = `mail/docs/${attachmentId}.pdf`
    expect(bucket.objects.has(key)).toBe(true)

    const response = await call('DELETE', `/accounts/${accountId}/folders/${folder.id}?deleteEmails=true`)
    expect(response.status).toBe(204)
    expect(store.getEmail(messageId)).toBeNull()
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM email_raw_messages WHERE message_id = ?', messageId)).toBe(0)
    expect(bucket.objects.has(key)).toBe(false)
    expect(bucket.objects.has(raw.object_key)).toBe(false)
  })
})

describe('email account deletion', () => {
  it('keeps the account and a retry marker when Durable Object cleanup fails', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const raw = await seedRaw(messageId)
    const base = fakeEmailMailboxNamespace(store)
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: {
        ...base,
        get: () => ({
          deleteAll: async () => { throw new Error('DO unavailable') },
        }) as unknown as DurableObjectStub,
      } as unknown as DurableObjectNamespace,
    })

    const failed = await call('DELETE', `/accounts/${accountId}`)
    expect(failed.status).toBe(503)
    expect((await errorOf(failed)).code).toBe('email_delete_failed')
    expect(count('SELECT COUNT(*) AS n FROM email_accounts WHERE id = ?', accountId)).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM email_account_deletions WHERE account_id = ?', accountId)).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM email_raw_messages WHERE message_id = ?', messageId)).toBe(1)
    expect(bucket.objects.has(raw.object_key)).toBe(true)

    env = testBindings(db, { FILES: bucket, EMAIL_MAILBOX: mailboxNamespace(store) })
    expect((await call('DELETE', `/accounts/${accountId}`)).status).toBe(204)
    expect(count('SELECT COUNT(*) AS n FROM email_accounts WHERE id = ?', accountId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM email_account_deletions WHERE account_id = ?', accountId)).toBe(0)
    expect(bucket.objects.has(raw.object_key)).toBe(false)
  })
})

describe('email listing and detail', () => {
  it('lists summaries with pagination and no attachments payload', async () => {
    seedMessage(newId(), { subject: 'Older', date: 1_000 })
    const newest = newId()
    seedMessage(newest, { subject: 'Newer', date: 2_000 })
    seedMessage(newId(), { folder: 'sent', subject: 'Sent mail', date: 3_000 })

    const response = await call('GET', `/accounts/${accountId}/emails?folder=inbox&limit=1&page=1`)
    expect(response.status).toBe(200)
    const page = await json<EmailListResponse>(response)
    expect(page.totalCount).toBe(2)
    expect(page.emails).toHaveLength(1)
    expect(page.emails[0]).toMatchObject({ id: newest, subject: 'Newer', folderId: 'inbox', read: false })
    expect(page.emails[0]!.date).toBe(new Date(2_000).toISOString())
    expect('attachments' in page.emails[0]!).toBe(false)
    expect(page.emails[0]!.snippet).toBe('Hello')

    const second = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/emails?folder=inbox&limit=1&page=2`))
    expect(second.emails).toHaveLength(1)
    expect(second.emails[0]!.subject).toBe('Older')
  })

  it('rejects an unknown folder and threads the listing on request', async () => {
    const missing = await call('GET', `/accounts/${accountId}/emails?folder=missing`)
    expect(missing.status).toBe(404)
    expect((await errorOf(missing)).code).toBe('email_folder_not_found')

    seedMessage(newId(), { threadId: 'thread-a', date: 1_000 })
    seedMessage(newId(), { threadId: 'thread-a', date: 2_000 })
    const threaded = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox&threaded=true`),
    )
    expect(threaded.totalCount).toBe(1)
    expect(threaded.emails[0]!.threadCount).toBe(2)
    expect(threaded.emails[0]!.read).toBe(false)
  })

  it('returns a message with its attachments, headers and references', async () => {
    const messageId = newId()
    seedMessage(messageId, {
      body: '<p>Full body</p>',
      bodySource: 'Full body',
      messageId: '<message@example.com>',
      emailReferences: JSON.stringify(['<one@example.com>', '<two@example.com>']),
      rawHeaders: JSON.stringify([{ key: 'Subject', value: 'Subject' }, { name: 'X-Test', value: 'yes' }]),
    })
    const attachmentId = await seedAttachment({ emailId: messageId })

    const response = await call('GET', `/accounts/${accountId}/emails/${messageId}`)
    expect(response.status).toBe(200)
    const message = await json<EmailMessage>(response)
    expect(message).toMatchObject({
      id: messageId,
      body: '<p>Full body</p>',
      bodySource: 'Full body',
      messageId: '<message@example.com>',
      references: ['<one@example.com>', '<two@example.com>'],
      rawHeaders: [{ key: 'Subject', value: 'Subject' }, { key: 'X-Test', value: 'yes' }],
    })
    expect(message.attachments).toHaveLength(1)
    expect(message.attachments[0]!.id).toBe(attachmentId)
    expect(message.attachments[0]!.url).toBe(`/api/email/files/${attachmentId}`)
    expect(message.deletedAt).toBeNull()
  })

  it('answers a missing message with the email code', async () => {
    const response = await call('GET', `/accounts/${accountId}/emails/${newId()}`)
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe('email_message_not_found')
  })
})

describe('email raw download', () => {
  it('serves a complete .eml with reconstructed headers and the HTML body', async () => {
    const messageId = newId()
    seedMessage(messageId, {
      subject: 'Quarterly report',
      sender: 'Ada <ada@example.com>',
      recipient: 'owner@example.com',
      cc: 'team@example.com',
      bcc: 'secret@example.com',
      body: '<p>The numbers are ready.</p>',
      messageId: '<message-1@example.com>',
      inReplyTo: '<parent@example.com>',
      emailReferences: JSON.stringify(['<root@example.com>', '<parent@example.com>']),
      rawHeaders: JSON.stringify([
        { key: 'Reply-To', value: 'ada@example.com' },
        { key: 'Subject', value: 'ignored duplicate' },
      ]),
      hasAttachment: true,
    })

    const response = await call('GET', `/accounts/${accountId}/emails/${messageId}/raw`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('message/rfc822')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-inkstone-raw-mime')).toBe('reconstructed')
    const disposition = response.headers.get('content-disposition') ?? ''
    expect(disposition).toContain('attachment')
    expect(disposition).toContain('filename="Quarterly report.eml"')

    const eml = await response.text()
    expect(eml).toContain('From: Ada <ada@example.com>')
    expect(eml).toContain('To: owner@example.com')
    expect(eml).toContain('Cc: team@example.com')
    expect(eml).toContain('Bcc: secret@example.com')
    expect(eml).toContain('Subject: Quarterly report')
    expect(eml).toContain('Date: ')
    expect(eml).toContain('Message-ID: <message-1@example.com>')
    expect(eml).toContain('In-Reply-To: <parent@example.com>')
    expect(eml).toContain('References: <root@example.com> <parent@example.com>')
    expect(eml).toContain('MIME-Version: 1.0')
    expect(eml).toContain('Content-Type: text/html; charset=utf-8')
    expect(eml).toContain('Content-Transfer-Encoding: 8bit')
    expect(eml).toContain('Reply-To: ada@example.com')
    expect(eml).not.toContain('ignored duplicate')
    expect(eml).toContain('X-Inkstone-Attachments-Omitted: true')
    expect(eml).toContain('\r\n\r\n<p>The numbers are ready.</p>')
  })

  it('serves stored original bytes with HEAD and Range support', async () => {
    const messageId = newId()
    seedMessage(messageId, { subject: 'Stored original' })
    const bytes = new Uint8Array([0x46, 0x72, 0x6f, 0x6d, 0x3a, 0x20, 0x61, 0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0xff])
    const raw = await seedRaw(messageId, bytes)
    const path = `/accounts/${accountId}/emails/${messageId}/raw`

    const response = await call('GET', path)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-inkstone-raw-mime')).toBe('original')
    expect(response.headers.get('content-type')).toBe('message/rfc822')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('etag')).toBe(`"${raw.sha256}"`)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)

    const head = await call('HEAD', path)
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(bytes.byteLength))
    expect(head.headers.get('x-inkstone-raw-mime')).toBe('original')
    expect(await head.text()).toBe('')

    const ranged = await app().request(`/api/email${path}`, { headers: { range: 'bytes=2-5' } }, env)
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe(`bytes 2-5/${bytes.byteLength}`)
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(bytes.slice(2, 6))

    const suffix = await app().request(`/api/email${path}`, { headers: { range: 'bytes=-2' } }, env)
    expect(suffix.status).toBe(206)
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(bytes.slice(-2))

    const invalid = await app().request(`/api/email${path}`, { headers: { range: 'bytes=99-100' } }, env)
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get('content-range')).toBe(`bytes */${bytes.byteLength}`)
  })

  it('keeps stored raw MIME inside its user', async () => {
    const messageId = newId()
    seedMessage(messageId)
    await seedRaw(messageId)
    const path = `/accounts/${accountId}/emails/${messageId}/raw`

    userId = newId()
    expect((await call('GET', path)).status).toBe(404)
  })

  it('strips injected line breaks and folds long header values', async () => {
    const messageId = newId()
    const longValue = 'word '.repeat(24).trim()
    seedMessage(messageId, {
      subject: 'Hello\r\nBcc: victim@example.com',
      sender: 'Ada\r\nX-Injected: yes <ada@example.com>',
      body: '<p>Body</p>',
      rawHeaders: JSON.stringify([
        { key: 'X-Note', value: 'safe\r\nX-Injected: no' },
        { key: 'X-Long', value: longValue },
        { key: 'Bad Header', value: 'x' },
      ]),
    })

    const response = await call('GET', `/accounts/${accountId}/emails/${messageId}/raw`)
    expect(response.status).toBe(200)
    const eml = await response.text()
    expect(eml).not.toContain('\r\nBcc:')
    expect(eml).not.toContain('\r\nX-Injected:')
    expect(eml).not.toContain('Bad Header:')
    expect(eml).toContain('Subject: Hello Bcc: victim@example.com')
    expect(eml).toContain('From: Ada X-Injected: yes <ada@example.com>')
    expect(eml).toContain('X-Note: safe X-Injected: no')
    expect(eml).toContain(`X-Long: ${longValue.slice(0, 60)}`)
    expect(eml).toContain('\r\n word')
    expect(eml).toContain('\r\n\r\n<p>Body</p>')
  })

  it('is owner-only and keeps the message inside its account', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const missing = await call('GET', `/accounts/${accountId}/emails/${newId()}/raw`)
    expect(missing.status).toBe(404)
    expect((await errorOf(missing)).code).toBe('email_message_not_found')

    userRole = 'member'
    const member = await call('GET', `/accounts/${accountId}/emails/${messageId}/raw`)
    expect(member.status).toBe(403)
    expect((await errorOf(member)).code).toBe('forbidden')

    userRole = 'owner'
    userId = newId()
    const other = await call('GET', `/accounts/${accountId}/emails/${messageId}/raw`)
    expect(other.status).toBe(404)
    expect((await errorOf(other)).code).toBe('email_account_not_found')
  })
})

describe('email updates, trash and moves', () => {
  it('updates read and starred flags', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const response = await call('PATCH', `/accounts/${accountId}/emails/${messageId}`, { read: true, starred: true })
    expect(response.status).toBe(200)
    expect(await json<EmailMessage>(response)).toMatchObject({ read: true, starred: true })
    expect(store.getEmail(messageId)).toMatchObject({ read: 1, starred: 1 })

    const invalid = await call('PATCH', `/accounts/${accountId}/emails/${messageId}`, { read: 'yes' })
    expect(invalid.status).toBe(400)
  })

  it('updates important and muted flags and filters lists by them', async () => {
    const importantId = newId()
    const mutedId = newId()
    seedMessage(importantId)
    seedMessage(mutedId)

    const response = await call('PATCH', `/accounts/${accountId}/emails/${importantId}`, { important: true })
    expect(response.status).toBe(200)
    expect(await json<EmailMessage>(response)).toMatchObject({ important: true, muted: false, followUpAt: null })
    expect((await call('PATCH', `/accounts/${accountId}/emails/${mutedId}`, { muted: true })).status).toBe(200)

    const importantList = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox&is_important=true`),
    )
    expect(importantList.emails.map((email) => email.id)).toEqual([importantId])
    expect(importantList.totalCount).toBe(1)
    const mutedList = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox&is_muted=true&threaded=true`),
    )
    expect(mutedList.emails.map((email) => email.id)).toEqual([mutedId])
    const everything = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox`),
    )
    expect(everything.totalCount).toBe(2)

    const invalid = await call('PATCH', `/accounts/${accountId}/emails/${importantId}`, { important: 'yes' })
    expect(invalid.status).toBe(400)
    expect((await call('PATCH', `/accounts/${accountId}/emails/${importantId}`, {})).status).toBe(400)
  })

  it('filters lists and search by focused', async () => {
    const focusedId = newId()
    const otherId = newId()
    seedMessage(focusedId, { focused: true })
    seedMessage(otherId, { focused: false })

    const other = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox&focused=0`),
    )
    expect(other.emails.map((email) => email.id)).toEqual([otherId])
    expect(other.emails[0]!.focused).toBe(false)
    expect(other.totalCount).toBe(1)

    const focused = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox&focused=1`),
    )
    expect(focused.emails.map((email) => email.id)).toEqual([focusedId])
    expect(focused.emails[0]!.focused).toBe(true)
    expect(focused.totalCount).toBe(1)

    const everything = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/emails?folder=inbox`),
    )
    expect(everything.totalCount).toBe(2)

    const searched = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?is_focused=false`),
    )
    expect(searched.emails.map((email) => email.id)).toEqual([otherId])
    expect(searched.totalCount).toBe(1)

    expect((await call('GET', `/accounts/${accountId}/emails?folder=inbox&focused=maybe`)).status).toBe(400)
    expect((await call('GET', `/accounts/${accountId}/search?is_focused=maybe`)).status).toBe(400)
  })

  it('moves a message between Focused and Other', async () => {
    const id = newId()
    seedMessage(id, { focused: false })
    const focused = await call('PATCH', `/accounts/${accountId}/emails/${id}`, { focused: true })
    expect(focused.status).toBe(200)
    expect(await json<EmailMessage>(focused)).toMatchObject({ id, focused: true })
    const other = await call('PATCH', `/accounts/${accountId}/emails/${id}`, { focused: false })
    expect(other.status).toBe(200)
    expect(await json<EmailMessage>(other)).toMatchObject({ id, focused: false })
    expect((await call('PATCH', `/accounts/${accountId}/emails/${id}`, { focused: 'yes' })).status).toBe(400)
  })

  it('soft-deletes, restores and permanently deletes a message with attachments', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const attachmentId = await seedAttachment({ emailId: messageId })
    const raw = await seedRaw(messageId)
    const key = `mail/docs/${attachmentId}.pdf`

    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}`)).status).toBe(204)
    expect(store.getEmail(messageId)).toBeNull()
    expect(bucket.objects.has(raw.object_key)).toBe(true)
    expect(await getEmailRawMimeMetadata(db, userId, accountId, messageId)).not.toBeNull()
    const trash = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/trash`))
    expect(trash.totalCount).toBe(1)
    expect(trash.emails[0]!.id).toBe(messageId)
    expect((await call('GET', `/accounts/${accountId}/emails/${messageId}`)).status).toBe(404)

    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/restore`)).status).toBe(204)
    expect(store.getEmail(messageId)?.folder_id).toBe('inbox')

    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}?permanent=true`)).status).toBe(204)
    expect(store.getEmail(messageId)).toBeNull()
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM email_raw_messages WHERE message_id = ?', messageId)).toBe(0)
    expect(bucket.objects.has(key)).toBe(false)
    expect(bucket.objects.has(raw.object_key)).toBe(false)

    const notInTrash = await call('POST', `/accounts/${accountId}/emails/${newId()}/restore`)
    expect(notInTrash.status).toBe(404)
    expect((await errorOf(notInTrash)).code).toBe('email_not_in_trash')
  })

  it('empties the trash only with confirmation', async () => {
    const messageId = newId()
    seedMessage(messageId)
    await call('DELETE', `/accounts/${accountId}/emails/${messageId}`)
    const attachmentId = await seedAttachment({ emailId: messageId })
    const raw = await seedRaw(messageId)
    const key = `mail/docs/${attachmentId}.pdf`

    const refused = await call('DELETE', `/accounts/${accountId}/trash`)
    expect(refused.status).toBe(400)
    expect(store.countTrash()).toBe(1)

    expect((await call('DELETE', `/accounts/${accountId}/trash?confirm=true`)).status).toBe(204)
    expect(store.countTrash()).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM email_raw_messages WHERE message_id = ?', messageId)).toBe(0)
    expect(bucket.objects.has(key)).toBe(false)
    expect(bucket.objects.has(raw.object_key)).toBe(false)
  })

  it('moves messages between folders and uses the trash for trash moves', async () => {
    const messageId = newId()
    seedMessage(messageId)
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/move`, { folderId: 'archive' })).status).toBe(204)
    expect(store.getEmail(messageId)?.folder_id).toBe('archive')

    const missingFolder = await call('POST', `/accounts/${accountId}/emails/${messageId}/move`, { folderId: 'nope' })
    expect(missingFolder.status).toBe(404)
    expect((await errorOf(missingFolder)).code).toBe('email_folder_not_found')

    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/move`, { folderId: 'trash' })).status).toBe(204)
    expect(store.getEmail(messageId)).toBeNull()
    expect(store.countTrash()).toBe(1)
  })
})

describe('email batch actions', () => {
  it('updates flags, moves, archives, trashes and restores selected messages', async () => {
    const first = newId()
    const second = newId()
    seedMessage(first)
    seedMessage(second)

    const read = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second, first],
      action: 'read',
    })
    expect(read.status).toBe(200)
    expect(await json<{ updated: number }>(read)).toEqual({ updated: 2 })
    expect(store.getEmail(first)?.read).toBe(1)
    expect(store.getEmail(second)?.read).toBe(1)

    const unread = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'unread',
    })
    expect(await json<{ updated: number }>(unread)).toEqual({ updated: 2 })
    expect(store.getEmail(first)?.read).toBe(0)

    const star = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'star',
    })
    expect(await json<{ updated: number }>(star)).toEqual({ updated: 2 })
    expect(store.getEmail(second)?.starred).toBe(1)
    const unstar = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'unstar',
    })
    expect(await json<{ updated: number }>(unstar)).toEqual({ updated: 2 })
    expect(store.getEmail(second)?.starred).toBe(0)

    const moved = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'move',
      folderId: 'archive',
    })
    expect(await json<{ updated: number }>(moved)).toEqual({ updated: 2, undoToken: expect.any(String) })
    expect(store.getEmail(first)?.folder_id).toBe('archive')
    expect(store.getEmail(second)?.folder_id).toBe('archive')

    const archived = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'archive',
    })
    expect(await json<{ updated: number }>(archived)).toEqual({ updated: 2, undoToken: expect.any(String) })
    expect(store.getEmail(first)?.folder_id).toBe('archive')

    const trashed = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'trash',
    })
    expect(await json<{ updated: number }>(trashed)).toEqual({ updated: 2, undoToken: expect.any(String) })
    expect(store.getEmail(first)).toBeNull()
    expect(store.countTrash()).toBe(2)

    const restored = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'restore',
    })
    expect(await json<{ updated: number }>(restored)).toEqual({ updated: 2 })
    expect(store.getEmail(first)?.folder_id).toBe('archive')
    expect(store.getEmail(second)?.deleted_at).toBeNull()
  })

  it('undoes a mixed-folder archive through the server record', async () => {
    const first = newId()
    const second = newId()
    seedMessage(first)
    seedMessage(second)
    const work = store.createFolder('Work')!.id
    expect(store.moveEmail(second, work)).toBe(true)

    const archived = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'archive',
    })
    const body = await json<{ updated: number, undoToken?: string }>(archived)
    expect(body.updated).toBe(2)
    expect(body.undoToken).toBeTruthy()

    const undone = await call('POST', `/accounts/${accountId}/emails/undo`, { tokens: [body.undoToken] })
    expect(undone.status).toBe(200)
    expect(await json<{ restored: number }>(undone)).toEqual({ restored: 2 })
    expect(store.getEmail(first)?.folder_id).toBe('inbox')
    expect(store.getEmail(second)?.folder_id).toBe(work)

    const repeated = await call('POST', `/accounts/${accountId}/emails/undo`, { tokens: [body.undoToken] })
    expect(repeated.status).toBe(404)
    expect((await errorOf(repeated)).code).toBe('email_undo_not_found')
  })

  it('validates undo tokens', async () => {
    const empty = await call('POST', `/accounts/${accountId}/emails/undo`, { tokens: [] })
    expect(empty.status).toBe(400)
    const invalid = await call('POST', `/accounts/${accountId}/emails/undo`, { tokens: ['nope'] })
    expect(invalid.status).toBe(400)
  })

  it('moves reported mail to spam and back to the inbox', async () => {
    const first = newId()
    const second = newId()
    seedMessage(first)
    seedMessage(second)

    const reported = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'spam',
    })
    expect(await json<{ updated: number }>(reported)).toEqual({ updated: 2, undoToken: expect.any(String) })
    expect(store.getEmail(first)?.folder_id).toBe('spam')
    expect(store.getEmail(second)?.deleted_at).toBeNull()
    const spamList = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/emails?folder=spam`))
    expect(spamList.totalCount).toBe(2)

    const cleared = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [first, second],
      action: 'notspam',
    })
    expect(await json<{ updated: number }>(cleared)).toEqual({ updated: 2, undoToken: expect.any(String) })
    expect(store.getEmail(first)?.folder_id).toBe('inbox')
    expect(store.getEmail(second)?.folder_id).toBe('inbox')
  })

  it('soft-deletes messages moved to the trash and leaves attachments alone', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const attachmentId = await seedAttachment({ emailId: messageId })
    const key = `mail/docs/${attachmentId}.pdf`

    const moved = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'move',
      folderId: 'trash',
    })
    expect(moved.status).toBe(200)
    expect(store.getEmail(messageId)).toBeNull()
    expect(store.countTrash()).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(1)
    expect(bucket.objects.has(key)).toBe(true)

    const trashed = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'trash',
    })
    expect(await json<{ updated: number }>(trashed)).toEqual({ updated: 0 })
  })

  it('updates all 100 selected messages without exceeding SQLite parameter limits', async () => {
    const ids = Array.from({ length: 100 }, () => newId())
    for (const id of ids) seedMessage(id)

    const response = await call('POST', `/accounts/${accountId}/emails/batch`, { ids, action: 'read' })

    expect(response.status).toBe(200)
    expect(await json<{ updated: number }>(response)).toEqual({ updated: 100 })
    expect(count('SELECT COUNT(*) AS n FROM email_messages WHERE read = 1')).toBe(100)
  })

  it('validates ids, actions, limits and target folders', async () => {
    const messageId = newId()
    seedMessage(messageId)

    const empty = await call('POST', `/accounts/${accountId}/emails/batch`, { ids: [], action: 'read' })
    expect(empty.status).toBe(400)
    const nonArray = await call('POST', `/accounts/${accountId}/emails/batch`, { ids: messageId, action: 'read' })
    expect(nonArray.status).toBe(400)
    const invalidId = await call('POST', `/accounts/${accountId}/emails/batch`, { ids: ['nope'], action: 'read' })
    expect(invalidId.status).toBe(400)
    const tooMany = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: Array.from({ length: 101 }, () => newId()),
      action: 'read',
    })
    expect(tooMany.status).toBe(400)
    const atLimit = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: Array.from({ length: 100 }, () => newId()),
      action: 'read',
    })
    expect(atLimit.status).toBe(200)
    expect(await json<{ updated: number }>(atLimit)).toEqual({ updated: 0 })
    const invalidAction = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'delete',
    })
    expect(invalidAction.status).toBe(400)
    const missingFolder = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'move',
    })
    expect(missingFolder.status).toBe(400)
    const unknownFolder = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'move',
      folderId: 'nope',
    })
    expect(unknownFolder.status).toBe(404)
    expect((await errorOf(unknownFolder)).code).toBe('email_folder_not_found')
    expect(store.getEmail(messageId)?.read).toBe(0)
  })

  it('treats another account as absent', async () => {
    const messageId = newId()
    seedMessage(messageId)
    userId = newId()
    const response = await call('POST', `/accounts/${accountId}/emails/batch`, {
      ids: [messageId],
      action: 'read',
    })
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe('email_account_not_found')
    expect(store.getEmail(messageId)?.read).toBe(0)
  })
})

describe('email batch organize actions', () => {
  it('applies tag, important and snooze to 100 messages through one batch call', async () => {
    const ids = Array.from({ length: 100 }, () => newId())
    for (const id of ids) seedMessage(id)
    const tag = store.createTag('work', '#336699')!
    const batch = vi.spyOn(store, 'batchOrganize')

    const tagged = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids,
      action: 'tag',
      tagId: tag.id,
    })
    expect(tagged.status).toBe(200)
    expect(await json<{ updated: number; failedIds: string[] }>(tagged)).toEqual({ updated: 100, failedIds: [] })
    expect(batch).toHaveBeenCalledTimes(1)
    expect(count('SELECT COUNT(*) AS n FROM email_message_tags WHERE tag_id = ?', tag.id)).toBe(100)

    const important = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids,
      action: 'important',
    })
    expect(important.status).toBe(200)
    expect(await json<{ updated: number; failedIds: string[] }>(important)).toEqual({ updated: 100, failedIds: [] })
    expect(count('SELECT COUNT(*) AS n FROM email_messages WHERE important = 1')).toBe(100)

    const until = Date.now() + 60 * 60 * 1000
    const snoozed = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids,
      action: 'snooze',
      until,
    })
    expect(snoozed.status).toBe(200)
    expect(await json<{ updated: number; failedIds: string[] }>(snoozed)).toEqual({ updated: 100, failedIds: [] })
    expect(count('SELECT COUNT(*) AS n FROM email_messages WHERE snoozed_until = ?', until)).toBe(100)

    const untagged = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids,
      action: 'untag',
      tagId: tag.id,
    })
    expect(untagged.status).toBe(200)
    expect(count('SELECT COUNT(*) AS n FROM email_message_tags WHERE tag_id = ?', tag.id)).toBe(0)
  })

  it('returns deterministic partial failures and validates inputs', async () => {
    const first = newId()
    const second = newId()
    seedMessage(first)
    seedMessage(second)
    expect(store.trashEmail(second)).toBe('inbox')
    const missing = newId()
    const label = store.createTag('labels', null)!

    const partial = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids: [first, second, missing],
      action: 'important',
    })
    expect(partial.status).toBe(200)
    expect(await json<{ updated: number; failedIds: string[] }>(partial)).toEqual({
      updated: 1,
      failedIds: [second, missing],
    })
    const snoozeUntil = Date.now() + 60 * 60 * 1000
    const snooze = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids: [first, second, missing],
      action: 'snooze',
      until: snoozeUntil,
    })
    expect(await json<{ updated: number; failedIds: string[] }>(snooze)).toEqual({
      updated: 1,
      failedIds: [second, missing],
    })
    const tagged = await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids: [first, missing],
      action: 'tag',
      tagId: label.id,
    })
    expect(await json<{ updated: number; failedIds: string[] }>(tagged)).toEqual({
      updated: 1,
      failedIds: [missing],
    })

    expect((await call('POST', `/accounts/${accountId}/emails/batch-organize`, { ids: [], action: 'important' })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/batch-organize`, { ids: [first], action: 'tag' })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/batch-organize`, { ids: [first], action: 'tag', tagId: newId() })).status).toBe(404)
    expect((await call('POST', `/accounts/${accountId}/emails/batch-organize`, { ids: [first], action: 'snooze', until: Date.now() - 1 })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/batch-organize`, {
      ids: Array.from({ length: 501 }, () => newId()),
      action: 'important',
    })).status).toBe(400)
  })
})

describe('email selection matching', () => {
  it('resolves folder selections with the same filters and thread rules as the visible list', async () => {
    const unreadFocused = newId()
    const readFocused = newId()
    const unreadOther = newId()
    const threadFirst = newId()
    const threadSecond = newId()
    seedMessage(unreadFocused, { subject: 'Alpha', read: false, focused: true, date: 4_000 })
    seedMessage(readFocused, { subject: 'Beta', read: true, focused: true, date: 3_000 })
    seedMessage(unreadOther, { subject: 'Gamma', read: false, focused: false, date: 2_000 })
    seedMessage(threadFirst, { subject: 'Delta', read: true, focused: true, threadId: 'conversation-a', date: 1_000 })
    seedMessage(threadSecond, { subject: 'Delta', read: true, focused: true, threadId: 'conversation-a', date: 1_500 })

    const unread = await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox', readFilter: 'unread', focusFilter: 'all', threaded: true },
    })
    expect(unread.status).toBe(200)
    const unreadResult = await json<EmailMatchResult>(unread)
    expect(new Set(unreadResult.ids)).toEqual(new Set([unreadFocused, unreadOther]))
    expect(unreadResult.totalCount).toBe(2)
    expect(unreadResult.capped).toBe(false)

    const focused = await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox', readFilter: 'read', focusFilter: 'focused', threaded: false },
    })
    const focusedResult = await json<EmailMatchResult>(focused)
    expect(new Set(focusedResult.ids)).toEqual(new Set([readFocused, threadFirst, threadSecond]))

    const threaded = await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox', readFilter: 'all', focusFilter: 'all', threaded: true },
    })
    const threadedResult = await json<EmailMatchResult>(threaded)
    expect(threadedResult.ids).toHaveLength(4)
    expect(new Set(threadedResult.ids)).toEqual(new Set([unreadFocused, readFocused, unreadOther, threadSecond]))
    expect(threadedResult.totalCount).toBe(4)

    const capped = await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox', readFilter: 'all', focusFilter: 'all', threaded: false },
      limit: 2,
    })
    const cappedResult = await json<EmailMatchResult>(capped)
    expect(cappedResult.ids).toHaveLength(2)
    expect(cappedResult.totalCount).toBe(5)
    expect(cappedResult.capped).toBe(true)
  })

  it('resolves search scopes and validates the selection request', async () => {
    const invoice = newId()
    const other = newId()
    const readInvoice = newId()
    seedMessage(invoice, { subject: 'Invoice March', read: false, date: 2_000 })
    seedMessage(other, { subject: 'Lunch plans', read: false, date: 1_000 })
    seedMessage(readInvoice, { subject: 'Invoice Paid', read: true, date: 3_000 })

    const matched = await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'search', query: 'Invoice is:unread' },
    })
    expect(matched.status).toBe(200)
    expect(await json<EmailMatchResult>(matched)).toEqual({
      ids: [invoice],
      totalCount: 1,
      capped: false,
    })

    expect((await call('POST', `/accounts/${accountId}/emails/match`, { scope: { mode: 'search', query: 42 } })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/match`, { scope: { mode: 'folder' } })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox', readFilter: 'spam' },
    })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'missing' },
    })).status).toBe(404)
    expect((await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'folder', folderId: 'inbox' },
      limit: 0,
    })).status).toBe(400)
  })
})

describe('email threads and search', () => {
  it('returns every message in a thread with attachments and marks it read', async () => {
    const first = newId()
    const second = newId()
    seedMessage(first, { threadId: 'thread-1', date: 1_000 })
    seedMessage(second, { threadId: 'thread-1', date: 2_000 })
    const attachmentId = await seedAttachment({ emailId: second })

    const response = await call('GET', `/accounts/${accountId}/threads/thread-1`)
    expect(response.status).toBe(200)
    const messages = await json<EmailMessage[]>(response)
    expect(messages.map((message) => message.id)).toEqual([first, second])
    expect(messages[1]!.attachments[0]!.id).toBe(attachmentId)

    expect((await call('POST', `/accounts/${accountId}/threads/thread-1/read`)).status).toBe(204)
    expect(store.getThreadEmails('thread-1').every((message) => message.read === 1)).toBe(true)
  })

  it('returns only the latest messages of a long thread, oldest first', async () => {
    const ids = Array.from({ length: EMAIL_THREAD_MAX_MESSAGES + 10 }, () => newId())
    ids.forEach((id, index) => seedMessage(id, { threadId: 'thread-long', date: 1_000 + index }))

    const response = await call('GET', `/accounts/${accountId}/threads/thread-long`)
    expect(response.status).toBe(200)
    const messages = await json<EmailMessage[]>(response)
    expect(messages).toHaveLength(EMAIL_THREAD_MAX_MESSAGES)
    expect(messages.map((message) => message.id)).toEqual(ids.slice(-EMAIL_THREAD_MAX_MESSAGES))
  })

  it('mutes and unmutes every message in a thread', async () => {
    seedMessage(newId(), { threadId: 'thread-1', date: 1_000 })
    seedMessage(newId(), { threadId: 'thread-1', date: 2_000 })
    seedMessage(newId(), { threadId: 'thread-2', date: 3_000 })

    const muted = await call('POST', `/accounts/${accountId}/threads/thread-1/mute`, { muted: true })
    expect(muted.status).toBe(204)
    expect(store.getThreadEmails('thread-1').every((message) => message.muted === 1)).toBe(true)
    expect(store.getThreadEmails('thread-2').every((message) => message.muted === 0)).toBe(true)

    const unmuted = await call('POST', `/accounts/${accountId}/threads/thread-1/mute`, { muted: false })
    expect(unmuted.status).toBe(204)
    expect(store.getThreadEmails('thread-1').every((message) => message.muted === 0)).toBe(true)

    expect((await call('POST', `/accounts/${accountId}/threads/thread-1/mute`, {})).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/threads/missing/mute`, { muted: true })).status).toBe(404)
  })

  it('searches with text, folder, flags and dates', async () => {
    const invoice = newId()
    seedMessage(invoice, {
      subject: 'Invoice 42',
      body: '<p>Please pay</p>',
      date: 1_000,
      hasAttachment: true,
      read: true,
    })
    seedMessage(newId(), { subject: 'Lunch', body: '<p>Hello</p>', date: 5_000 })

    const response = await call(
      'GET',
      `/accounts/${accountId}/search?query=Invoice&folder=inbox&is_read=true&has_attachment=true&date_start=500&date_end=2000`,
    )
    expect(response.status).toBe(200)
    const result = await json<EmailListResponse & { emails: Array<{ id: string; folderName?: string | null }> }>(
      response,
    )
    expect(result.totalCount).toBe(1)
    expect(result.emails[0]).toMatchObject({ id: invoice, folderName: 'Inbox' })

    const invalidDate = await call('GET', `/accounts/${accountId}/search?date_start=not-a-date`)
    expect(invalidDate.status).toBe(400)
    const invalidFlag = await call('GET', `/accounts/${accountId}/search?is_starred=maybe`)
    expect(invalidFlag.status).toBe(400)
    const invalidImportant = await call('GET', `/accounts/${accountId}/search?is_important=maybe`)
    expect(invalidImportant.status).toBe(400)

    const excluded = await call(
      'GET',
      `/accounts/${accountId}/search?exclude=${encodeURIComponent(JSON.stringify([{ field: 'hasAttachment', value: false }]))}`,
    )
    expect(excluded.status).toBe(200)
    const excludedResult = await json<EmailListResponse>(excluded)
    expect(excludedResult.emails.some((email) => email.id === invoice)).toBe(false)
    expect(excludedResult.totalCount).toBe(1)
    expect((await call('GET', `/accounts/${accountId}/search?exclude=not-json`)).status).toBe(400)
    expect((await call(
      'GET',
      `/accounts/${accountId}/search?exclude=${encodeURIComponent(JSON.stringify([{ field: 'unknown', value: true }]))}`,
    )).status).toBe(400)
    expect((await call(
      'GET',
      `/accounts/${accountId}/search?exclude=${encodeURIComponent(JSON.stringify([{ field: 'isRead', value: 'yes' }]))}`,
    )).status).toBe(400)

    const at = Date.now() + 60 * 60 * 1000
    const flagged = newId()
    seedMessage(flagged, { subject: 'Tracked' })
    expect((await call('PATCH', `/accounts/${accountId}/emails/${flagged}`, { important: true })).status).toBe(200)
    expect((await call('POST', `/accounts/${accountId}/emails/${flagged}/follow-up`, { at })).status).toBe(200)
    const filtered = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?is_important=true&is_followup=true&is_muted=false`),
    )
    expect(filtered.emails.map((email) => email.id)).toEqual([flagged])
    expect(filtered.totalCount).toBe(1)
  })

  it('uses the account time zone for search day bounds and bulk match', async () => {
    sqlite.prepare('INSERT INTO chat_settings (user_id, config, updated_at) VALUES (?, ?, ?)')
      .run(userId, JSON.stringify({ timezone: 'Asia/Shanghai' }), 1)
    const config = await json<{ timeZone?: string }>(await call('GET', '/config'))
    expect(config.timeZone).toBe('Asia/Shanghai')
    const localDay = newId()
    seedMessage(localDay, { subject: 'Local day', date: Date.parse('2026-12-21T16:30:00Z') })
    const priorDay = newId()
    seedMessage(priorDay, { subject: 'Prior day', date: Date.parse('2026-12-21T15:59:59Z') })

    const searched = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?date_start=2026-12-22&date_end=2026-12-23`),
    )
    expect(searched.emails.map((email) => email.id)).toEqual([localDay])

    const matched = await json<EmailMatchResult>(await call('POST', `/accounts/${accountId}/emails/match`, {
      scope: { mode: 'search', query: 'after:2026-12-22 before:2026-12-23' },
    }))
    expect(matched.ids).toEqual([localDay])

    const invalidDay = await call('GET', `/accounts/${accountId}/search?date_start=2026-02-30`)
    expect(invalidDay.status).toBe(400)
  })

  it('requires every word, honours -exclusions and keeps quoted phrases exact', async () => {
    const invoice = newId()
    seedMessage(invoice, { subject: '发票 三月', body: '<p>请下周处理</p>', date: 1_000 })
    const reversed = newId()
    seedMessage(reversed, { subject: '三月杂记', body: '<p>另附发票一份</p>', date: 2_000 })
    const newsletter = newId()
    seedMessage(newsletter, { subject: '发票 三月', body: '<p>weekly newsletter 请下周处理</p>', date: 3_000 })

    const both = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?${new URLSearchParams({ query: '发票 三月' })}`),
    )
    expect(new Set(both.emails.map((email) => email.id))).toEqual(new Set([invoice, newsletter, reversed]))
    expect(both.totalCount).toBe(3)

    const excluded = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?${new URLSearchParams({ query: '发票 三月 -newsletter' })}`),
    )
    expect(new Set(excluded.emails.map((email) => email.id))).toEqual(new Set([invoice, reversed]))

    const negatedFrom = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?${new URLSearchParams({ query: '-alice@example.com' })}`),
    )
    expect(negatedFrom).toEqual({ emails: [], totalCount: 0 })

    const phrase = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?${new URLSearchParams({ query: '"发票 三月"' })}`),
    )
    expect(new Set(phrase.emails.map((email) => email.id))).toEqual(new Set([invoice, newsletter]))

    const missingPhrase = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?${new URLSearchParams({ query: '"三月 发票"' })}`),
    )
    expect(missingPhrase).toEqual({ emails: [], totalCount: 0 })
  })

  it('filters on the cc: operator', async () => {
    const copied = newId()
    seedMessage(copied, { cc: 'Carol <carol@example.com>', date: 2_000 })
    seedMessage(newId(), { date: 1_000 })

    const result = await json<EmailListResponse>(
      await call('GET', `/accounts/${accountId}/search?cc=carol`),
    )
    expect(result.emails.map((email) => email.id)).toEqual([copied])
    expect(result.totalCount).toBe(1)
  })

  it('truncates overlong LIKE terms instead of returning nothing', async () => {
    const overlong = 'é'.repeat(60)
    const id = newId()
    seedMessage(id, { subject: overlong, sender: overlong, recipient: overlong, cc: overlong, bcc: overlong })

    for (const field of ['query', 'from', 'to', 'cc', 'subject']) {
      const params = new URLSearchParams({ [field]: overlong })
      const response = await call('GET', `/accounts/${accountId}/search?${params}`)
      expect(response.status).toBe(200)
      const result = await json<EmailListResponse>(response)
      expect(result.emails.map((email) => email.id)).toEqual([id])
    }

    const boundary = 'ñ'.repeat(24)
    const boundaryId = newId()
    seedMessage(boundaryId, { subject: boundary })
    const params = new URLSearchParams({ query: boundary })
    const response = await call('GET', `/accounts/${accountId}/search?${params}`)
    expect(response.status).toBe(200)
    const result = await json<EmailListResponse>(response)
    expect(result.totalCount).toBe(1)
    expect(result.emails.map((email) => email.id)).toEqual([boundaryId])
  })
})

describe('email drafts and attachments', () => {
  it('saves and replaces a draft, storing HTML as the body and markdown as the source', async () => {
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Draft',
      body: 'Hello **there**',
      bodyHtml: '<p>Hello <strong>there</strong></p>',
    })
    expect(created.status).toBe(201)
    const { draftId } = await json<{ draftId: string }>(created)
    const draft = store.getEmail(draftId)
    expect(draft).toMatchObject({
      folder_id: 'draft',
      subject: 'Draft',
      recipient: 'bob@example.com',
      body: '<p>Hello <strong>there</strong></p>',
      body_source: 'Hello **there**',
    })

    const replaced = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Draft two',
      body: 'Updated',
      bodyHtml: '<p>Updated</p>',
    })
    expect(replaced.status).toBe(200)
    expect(await json<{ draftId: string }>(replaced)).toMatchObject({ draftId })
    expect(store.getEmail(draftId)?.subject).toBe('Draft two')
    expect(store.getEmail(draftId)?.body_source).toBe('Updated')

    const missing = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId: newId(),
      to: 'bob@example.com',
      subject: 'Gone',
      body: '',
      bodyHtml: '',
    })
    expect(missing.status).toBe(404)

    const tooLong = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'x'.repeat(EMAIL_SUBJECT_MAX_CHARS + 1),
      body: '',
      bodyHtml: '',
    })
    expect(tooLong.status).toBe(400)
    expect((await errorOf(tooLong)).code).toBe('email_draft_invalid')
  })

  it('accepts both draft bodies at 1 MiB and rejects either one over the UTF-8 limit', async () => {
    expect(EMAIL_BODY_MAX_BYTES).toBe(1024 * 1024)
    const body = 'x'.repeat(EMAIL_BODY_MAX_BYTES)
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Boundary',
      body,
      bodyHtml: body,
    })
    expect(created.status).toBe(201)
    const { draftId } = await json<{ draftId: string }>(created)
    expect(store.getEmail(draftId)).toMatchObject({ body, body_source: body })

    const oversized = 'é'.repeat(EMAIL_BODY_MAX_BYTES / 2 + 1)
    for (const field of ['body', 'bodyHtml'] as const) {
      const response = await call('POST', `/accounts/${accountId}/drafts`, {
        to: 'bob@example.com',
        subject: `Oversized ${field}`,
        body: field === 'body' ? oversized : 'Small',
        bodyHtml: field === 'bodyHtml' ? oversized : '<p>Small</p>',
      })
      expect(response.status).toBe(413)
      expect(await errorOf(response)).toEqual({
        code: 'payload_too_large',
        message: 'The draft body exceeds the 1 MiB limit',
      })
    }
    expect(store.getEmails({ folder: 'draft' })).toHaveLength(1)
  })

  it('refuses a draft write typed on a superseded revision and names the newer copy', async () => {
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Mine',
      body: 'typed here',
      bodyHtml: '<p>typed here</p>',
    })
    const { draftId, updatedAt } = await json<{ draftId: string; updatedAt: number }>(created)

    // Another device wrote this draft after the copy the save above was typed on.
    sqlite.prepare(`UPDATE email_messages SET subject = 'Theirs', body = '<p>their text</p>',
      body_source = 'their text', updated_at = ?1 WHERE id = ?2`).run(updatedAt + 5, draftId)

    const stale = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Mine still',
      body: 'still mine',
      bodyHtml: '<p>still mine</p>',
      expectedUpdatedAt: updatedAt,
    })
    expect(stale.status).toBe(409)
    const failure = await json<{ error: { details?: { server?: { subject?: string; updatedAt?: number } } } }>(stale)
    expect(failure.error.details?.server?.subject).toBe('Theirs')
    // The other device's text was not overwritten by the refused write.
    expect(store.getEmail(draftId)?.subject).toBe('Theirs')

    const accepted = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Mine, on the newer copy',
      body: 'still mine',
      bodyHtml: '<p>still mine</p>',
      expectedUpdatedAt: updatedAt + 5,
    })
    expect(accepted.status).toBe(200)
    expect(store.getEmail(draftId)?.subject).toBe('Mine, on the newer copy')
  })

  it('links an unfiled attachment to a draft and unlinks it into deletion', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'With file',
      body: '',
      bodyHtml: '',
    }))
    const attachmentId = await seedAttachment({ emailId: null, account: null })
    const key = `mail/docs/${attachmentId}.pdf`

    const linked = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, { attachmentId })
    expect(linked.status).toBe(200)
    expect(await json(linked)).toMatchObject({
      attachmentId,
      contentId: null,
      disposition: 'attachment',
      createdAt: expect.any(String),
      updatedAt: expect.any(Number),
    })
    const row = sqlite.prepare('SELECT email_id, account_id FROM email_attachments WHERE id = ?').get(attachmentId) as {
      email_id: string
      account_id: string
    }
    expect(row).toEqual({ email_id: draftId, account_id: accountId })
    expect(store.getEmail(draftId)?.has_attachment).toBe(1)

    const detached = await call('DELETE', `/accounts/${accountId}/drafts/${draftId}/attachments/${attachmentId}`)
    expect(detached.status).toBe(200)
    expect(await json(detached)).toMatchObject({ scheduledInvalidated: false, updatedAt: expect.any(Number) })
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(0)
    expect(bucket.objects.has(key)).toBe(false)
    expect(store.getEmail(draftId)?.has_attachment).toBe(0)
  })

  it('rejects a save whose attachment set or version differs from the server draft', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'With file',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
    }))
    const attachmentId = await seedAttachment({ emailId: null, account: null })
    const linked = await json<{ createdAt: string; updatedAt: number }>(await call(
      'POST',
      `/accounts/${accountId}/drafts/${draftId}/attachments`,
      { attachmentId },
    ))
    const save = (expectedAttachments: unknown) => call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Edited',
      body: 'Hello again',
      bodyHtml: '<p>Hello again</p>',
      expectedUpdatedAt: linked.updatedAt,
      expectedAttachments,
    })

    const staleSet = await save([])
    expect(staleSet.status).toBe(409)
    const staleBody = await json<{ error: { code: string; details?: { server?: { updatedAt: number; attachments: unknown[] } } } }>(staleSet)
    expect(staleBody.error.code).toBe('conflict')
    expect(staleBody.error.details?.server?.attachments).toEqual([expect.objectContaining({
      id: attachmentId,
      filename: 'report.pdf',
      version: linked.createdAt,
    })])

    const staleVersion = await save([{ id: attachmentId, version: 'old-version' }])
    expect(staleVersion.status).toBe(409)

    const invalidList = await save('not-a-list')
    expect(invalidList.status).toBe(400)

    const fresh = await save([{ id: attachmentId, version: linked.createdAt }])
    expect(fresh.status).toBe(200)
    expect(store.getEmail(draftId)?.subject).toBe('Edited')
  })

  it('invalidates a scheduled send when the draft is edited or an attachment changes', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Scheduled',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
    }))
    const insertJob = (id: string, status: string): void => {
      sqlite.prepare(
        `INSERT INTO email_scheduled_sends (
           id, user_id, account_id, draft_id, operation_id, send_at, snapshot_json, status, attempts, claimed_at, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, NULL, NULL, ?, ?)`,
      ).run(id, userId, accountId, draftId, newId(), Date.now() + 60_000, status, Date.now(), Date.now())
    }
    const jobId = newId()
    insertJob(jobId, 'queued')
    const saved = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Edited',
      body: 'New body',
      bodyHtml: '<p>New body</p>',
    })
    expect(saved.status).toBe(200)
    expect(await json(saved)).toMatchObject({ draftId, scheduledInvalidated: true })
    expect(sqlite.prepare('SELECT status, last_error FROM email_scheduled_sends WHERE id = ?').get(jobId))
      .toEqual({ status: 'cancelled', last_error: 'draft_changed' })

    const attachmentId = await seedAttachment({ emailId: draftId, account: accountId })
    const secondJob = newId()
    insertJob(secondJob, 'queued')
    const detached = await call('DELETE', `/accounts/${accountId}/drafts/${draftId}/attachments/${attachmentId}`)
    expect(await json(detached)).toMatchObject({ scheduledInvalidated: true, updatedAt: expect.any(Number) })
    expect(sqlite.prepare('SELECT status, last_error FROM email_scheduled_sends WHERE id = ?').get(secondJob))
      .toEqual({ status: 'cancelled', last_error: 'draft_changed' })

    const runningJob = newId()
    insertJob(runningJob, 'running')
    const refused = await call('POST', `/accounts/${accountId}/drafts`, {
      draftId,
      to: 'bob@example.com',
      subject: 'Too late',
      body: 'Should not save',
      bodyHtml: '<p>Should not save</p>',
    })
    expect(refused.status).toBe(409)
    expect((await errorOf(refused)).code).toBe('email_scheduled_sending')
    expect(store.getEmail(draftId)?.subject).toBe('Edited')
  })

  it('refuses to link a locked attachment or one from another draft', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'With file',
      body: '',
      bodyHtml: '',
    }))
    const locked = await seedAttachment({ emailId: null, account: null, locked: 1 })
    const lockedResponse = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: locked,
    })
    expect(lockedResponse.status).toBe(409)
    expect((await errorOf(lockedResponse)).code).toBe('email_attachment_locked')

    const otherDraft = newId()
    seedMessage(otherDraft, { folder: 'draft' })
    const linkedElsewhere = await seedAttachment({ emailId: otherDraft })
    const notFound = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: linkedElsewhere,
    })
    expect(notFound.status).toBe(404)
    expect((await errorOf(notFound)).code).toBe('email_attachment_not_found')
  })

  it('links an image inline with a generated content id', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Inline image',
      body: '',
      bodyHtml: '',
    }))
    const attachmentId = await seedAttachment({
      emailId: null,
      account: null,
      filename: 'photo.png',
      mime: 'image/png',
    })
    const response = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId,
      inline: true,
    })
    expect(response.status).toBe(200)
    const body = await json<{ attachmentId: string; contentId: string; disposition: string }>(response)
    expect(body.attachmentId).toBe(attachmentId)
    expect(body.contentId).toMatch(/^[0-9a-z]{26}$/)
    expect(body.disposition).toBe('inline')
    const row = sqlite.prepare('SELECT email_id, content_id, disposition FROM email_attachments WHERE id = ?')
      .get(attachmentId)
    expect(row).toEqual({ email_id: draftId, content_id: body.contentId, disposition: 'inline' })
  })

  it('validates a supplied content id and requires inline mode', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Inline image',
      body: '',
      bodyHtml: '',
    }))
    const supplied = await seedAttachment({
      emailId: null,
      account: null,
      filename: 'photo.png',
      mime: 'image/png',
    })
    const accepted = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: supplied,
      inline: true,
      contentId: '<photo@inkstone>',
    })
    expect(accepted.status).toBe(200)
    expect(await json(accepted)).toMatchObject({
      attachmentId: supplied,
      contentId: 'photo@inkstone',
      disposition: 'inline',
      createdAt: expect.any(String),
      updatedAt: expect.any(Number),
    })

    const unsafe = await seedAttachment({
      emailId: null,
      account: null,
      filename: 'other.png',
      mime: 'image/png',
    })
    const rejected = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: unsafe,
      inline: true,
      contentId: 'bad id;',
    })
    expect(rejected.status).toBe(400)
    expect((await errorOf(rejected)).code).toBe('email_draft_invalid')

    const withoutInline = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: unsafe,
      contentId: 'photo@inkstone',
    })
    expect(withoutInline.status).toBe(400)
    expect((await errorOf(withoutInline)).code).toBe('email_draft_invalid')
  })

  it('rejects inline linking for non-image and unsafe image attachments', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Inline image',
      body: '',
      bodyHtml: '',
    }))
    const document = await seedAttachment({ emailId: null, account: null })
    const documentResponse = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: document,
      inline: true,
    })
    expect(documentResponse.status).toBe(400)
    expect((await errorOf(documentResponse)).code).toBe('bad_request')

    const vector = await seedAttachment({
      emailId: null,
      account: null,
      filename: 'shape.svg',
      mime: 'image/svg+xml',
    })
    const vectorResponse = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId: vector,
      inline: true,
    })
    expect(vectorResponse.status).toBe(400)
    expect((await errorOf(vectorResponse)).code).toBe('bad_request')
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE email_id = ?', draftId)).toBe(0)
  })

  it('does not link another user image inline', async () => {
    const { draftId } = await json<{ draftId: string }>(await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Inline image',
      body: '',
      bodyHtml: '',
    }))
    const attachmentId = await seedAttachment({
      emailId: null,
      account: null,
      owner: newId(),
      filename: 'photo.png',
      mime: 'image/png',
    })
    const response = await call('POST', `/accounts/${accountId}/drafts/${draftId}/attachments`, {
      attachmentId,
      inline: true,
    })
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe('email_attachment_not_found')
  })
})

describe('email send idempotency', () => {
  function useEmailProvider(messageId = 'provider-1') {
    const send = vi.fn(async () => ({ messageId }))
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: mailboxNamespace(store),
      EMAIL: { send } as unknown as Env['EMAIL'],
    })
    return send
  }

  function sendInput(operationId: string) {
    return {
      to: 'bob@example.com',
      subject: 'Hello',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
      operationId,
    }
  }

  it('keeps a missing reply original as 404 when the operation is replayed', async () => {
    const send = useEmailProvider()
    const originalId = newId()
    const input = sendInput('reply-missing-original')

    const first = await call('POST', `/accounts/${accountId}/emails/${originalId}/reply`, input)
    const replay = await call('POST', `/accounts/${accountId}/emails/${originalId}/reply`, input)

    expect(first.status).toBe(404)
    expect(replay.status).toBe(404)
    expect(await errorOf(replay)).toMatchObject({ message: 'Original email not found' })
    expect(send).not.toHaveBeenCalled()
  })

  it('does not claim an attachment load failure as sent and retries the same operation', async () => {
    const send = useEmailProvider('attachment-provider-1')
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'With attachment',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
    })
    const { draftId } = await json<{ draftId: string }>(created)
    const attachmentId = await seedAttachment({ emailId: draftId })
    const key = `mail/docs/${attachmentId}.pdf`
    bucket.objects.delete(key)
    const input = { ...sendInput('draft-attachment-retry'), attachmentIds: [attachmentId] }
    const path = `/accounts/${accountId}/drafts/${draftId}/send`

    expect((await call('POST', path, input)).status).toBe(404)
    const failedReplay = await call('POST', path, input)
    expect(failedReplay.status).toBe(404)
    expect(await json(failedReplay)).not.toMatchObject({ status: 'sent' })
    expect(store.getEmail(draftId)).toMatchObject({ folder_id: 'draft', delivery_status: null })
    expect(send).not.toHaveBeenCalled()

    await bucket.put(key, new TextEncoder().encode('attachment bytes'), {
      httpMetadata: { contentType: 'application/pdf' },
      customMetadata: { sha256: `sha-${attachmentId}` },
    })
    const sent = await call('POST', path, input)
    const replay = await call('POST', path, input)
    expect(sent.status).toBe(202)
    expect(replay.status).toBe(200)
    expect(await json(replay)).toEqual(await json(sent))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('refuses to send when the attachments exceed the per-message total', async () => {
    const send = useEmailProvider('attachment-total-provider')
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Too heavy',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
    })
    const { draftId } = await json<{ draftId: string }>(created)
    const first = await seedAttachment({ emailId: draftId })
    const second = await seedAttachment({ emailId: draftId, filename: 'second.pdf' })
    const heavy = EMAIL_ATTACHMENT_TOTAL_MAX_BYTES / 2 + 1
    sqlite.prepare(`UPDATE email_attachments SET size = ?1 WHERE id IN (?2, ?3)`).run(heavy, first, second)
    const input = { ...sendInput('draft-attachments-total'), attachmentIds: [first, second] }
    const path = `/accounts/${accountId}/drafts/${draftId}/send`

    const refused = await call('POST', path, input)
    expect(refused.status).toBe(413)
    expect((await errorOf(refused)).code).toBe('payload_too_large')
    expect(send).not.toHaveBeenCalled()
    expect(store.getEmail(draftId)).toMatchObject({ folder_id: 'draft', delivery_status: null })
  })

  it('allows the same operation to retry after a claimed draft could not be moved', async () => {
    const send = useEmailProvider('draft-provider-1')
    const created = await call('POST', `/accounts/${accountId}/drafts`, {
      to: 'bob@example.com',
      subject: 'Retry move',
      body: 'Hello',
      bodyHtml: '<p>Hello</p>',
    })
    const { draftId } = await json<{ draftId: string }>(created)
    const move = vi.spyOn(store, 'sendDraft').mockReturnValueOnce(false)
    const input = sendInput('draft-move-retry')
    const path = `/accounts/${accountId}/drafts/${draftId}/send`

    expect((await call('POST', path, input)).status).toBe(404)
    move.mockRestore()
    const retried = await call('POST', path, input)
    expect(retried.status).toBe(202)
    expect(await json(retried)).toMatchObject({ id: draftId, status: 'sent', messageId: 'draft-provider-1' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sends a draft with the same local Message-ID and threading headers stored in rawHeaders', async () => {
    const send = useEmailProvider('draft-threading-provider')
    const originalId = newId()
    seedMessage(originalId, {
      folder: 'sent',
      subject: 'Roadmap',
      messageId: '<original@example.com>',
      threadId: originalId,
      emailReferences: JSON.stringify(['<root@example.com>']),
    })
    const draftId = newId()
    seedMessage(draftId, {
      folder: 'draft',
      subject: 'Re: Roadmap',
      recipient: 'bob@example.com',
      inReplyTo: originalId,
      threadId: originalId,
    })

    const response = await call('POST', `/accounts/${accountId}/drafts/${draftId}/send`, sendInput('draft-threading'))

    expect(response.status).toBe(202)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      headers: {
        'In-Reply-To': '<original@example.com>',
        References: '<root@example.com> <original@example.com>',
        'Message-ID': `<${draftId}@example.com>`,
      },
    }))
    const stored = store.getEmail(draftId)!
    expect(stored.message_id).toBe(`${draftId}@example.com`)
    expect(JSON.parse(stored.raw_headers!)).toEqual(expect.arrayContaining([
      { key: 'message-id', value: `<${draftId}@example.com>` },
      { key: 'in-reply-to', value: '<original@example.com>' },
      { key: 'references', value: '<root@example.com> <original@example.com>' },
    ]))
  })

  it('retries a failed send with its existing local Message-ID', async () => {
    const send = useEmailProvider('retry-provider')
    const messageId = newId()
    const outgoingId = `${messageId}@example.com`
    seedMessage(messageId, {
      folder: 'sent',
      recipient: 'bob@example.com',
      messageId: outgoingId,
      deliveryStatus: 'failed',
      deliveryError: 'Provider unavailable',
    })

    const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/retry`)

    expect(response.status).toBe(202)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      headers: { 'Message-ID': `<${outgoingId}>` },
    }))
  })

  it('returns the first direct-send result on a normal duplicate request', async () => {
    const send = useEmailProvider('direct-provider-1')
    const input = sendInput('direct-duplicate')

    const first = await call('POST', `/accounts/${accountId}/emails`, input)
    const replay = await call('POST', `/accounts/${accountId}/emails`, input)

    expect(first.status).toBe(202)
    expect(replay.status).toBe(200)
    expect(await json(replay)).toEqual(await json(first))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('allows only one concurrent retry to call the provider', async () => {
    const send = useEmailProvider('retry-provider-1')
    const id = newId()
    store.createEmail('sent', {
      id,
      subject: 'Retry once',
      sender: accountId,
      recipient: 'bob@example.com',
      date: Date.now(),
      body: '<p>Hello</p>',
      deliveryStatus: 'failed',
      deliveryError: 'Provider refused',
    })

    const responses = await Promise.all([
      call('POST', `/accounts/${accountId}/emails/${id}/retry`),
      call('POST', `/accounts/${accountId}/emails/${id}/retry`),
    ])

    expect(responses.map((response) => response.status).sort()).toEqual([202, 409])
    expect(send).toHaveBeenCalledTimes(1)
    expect(store.getEmail(id)?.delivery_status).toBe('sent')
  })

  it('reports pending, failed and unconfirmed delivery states instead of sent on replay', async () => {
    const send = useEmailProvider('delivery-provider-1')
    const input = sendInput('delivery-state-replay')
    const first = await call('POST', `/accounts/${accountId}/emails`, input)
    const { id } = await json<{ id: string }>(first)

    store.updateDelivery(id, 'pending', null)
    const pending = await call('POST', `/accounts/${accountId}/emails`, input)
    expect(pending.status).toBe(200)
    expect(await json(pending)).toEqual({ id, status: 'pending' })

    store.updateDelivery(id, 'failed', 'Provider refused the message')
    const failed = await call('POST', `/accounts/${accountId}/emails`, input)
    expect(failed.status).toBe(200)
    expect(await json(failed)).toEqual({ id, status: 'failed', error: 'Provider refused the message' })

    sqlite.prepare('UPDATE email_messages SET delivery_status = NULL WHERE id = ?').run(id)
    expect((await call('POST', `/accounts/${accountId}/emails`, input)).status).toBe(409)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('stores an uncertain provider outcome as unknown and never resends it automatically', async () => {
    const send = useEmailProvider('unknown-provider-1')
    send.mockRejectedValueOnce(new ApiError(502, 'email_send_failed', 'provider timeout', { sendDisposition: 'unknown' }))
    const input = sendInput('unknown-delivery')

    const first = await call('POST', `/accounts/${accountId}/emails`, input)
    expect(first.status).toBe(202)
    const body = await json<{ id: string; status: string; error?: string }>(first)
    expect(body).toMatchObject({ status: 'unknown', error: expect.stringContaining('provider timeout') })
    expect(store.getEmail(body.id)?.delivery_status).toBe('unknown')

    const replay = await call('POST', `/accounts/${accountId}/emails`, input)
    expect(replay.status).toBe(200)
    expect(await json(replay)).toEqual(body)

    const retry = await call('POST', `/accounts/${accountId}/emails/${body.id}/retry`)
    expect(retry.status).toBe(409)
    expect((await errorOf(retry)).code).toBe('email_not_retryable')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('recovers when storing the sent status fails once after the provider accepted', async () => {
    const send = useEmailProvider('sent-after-retry')
    const update = vi.spyOn(store, 'updateDelivery')
      .mockRejectedValueOnce(new Error('Durable Object busy'))

    const response = await call('POST', `/accounts/${accountId}/emails`, sendInput('store-retry'))
    const body = await json<{ id: string; status: string; messageId?: string }>(response)

    expect(response.status).toBe(202)
    expect(body).toMatchObject({ status: 'sent', messageId: 'sent-after-retry' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(update.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(store.getEmail(body.id)?.delivery_status).toBe('sent')
  })

  it('reuses the original operation id as the provider idempotency key when retrying a refusal', async () => {
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: mailboxNamespace(store),
      DO_AUTH_KEY: 'test-internal-key',
      CREDENTIAL_VAULT: testDurableObjectNamespace(
        async (request) => await new CredentialVault(fakeVaultState(), env).fetch(request),
      ),
    })
    const configured = await call('PATCH', '/deployment', {
      domains: [],
      provider: 'resend',
      resendFrom: 'Inkstone <mail@example.com>',
      resendApiKey: 're_live_12345678',
    })
    expect(configured.status).toBe(200)
    const keys: string[] = []
    let calls = 0
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      keys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '')
      calls += 1
      if (calls === 1) return new Response('sender rejected', { status: 422 })
      return new Response(JSON.stringify({ id: 'resend-retry-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const input = sendInput('op-stable-key')
    const first = await call('POST', `/accounts/${accountId}/emails`, input)
    expect(first.status).toBe(502)
    const failed = await json<{ id: string; status: string }>(first)
    expect(failed.status).toBe('failed')
    expect(store.getEmail(failed.id)?.delivery_status).toBe('failed')

    const retried = await call('POST', `/accounts/${accountId}/emails/${failed.id}/retry`)
    expect(retried.status).toBe(202)
    expect(await json(retried)).toMatchObject({ id: failed.id, status: 'sent', messageId: 'resend-retry-1' })
    expect(keys).toEqual(['op-stable-key', 'op-stable-key'])
    expect(store.getEmail(failed.id)?.delivery_status).toBe('sent')
  })
})

describe('MCP email sending', () => {
  function context() {
    seedUser(sqlite, userId, 'owner')
    return { env, userId, role: 'owner' as const }
  }

  function useEmailProvider(messageId: string) {
    const send = vi.fn(async () => ({ messageId }))
    env = testBindings(db, {
      FILES: bucket,
      EMAIL_MAILBOX: mailboxNamespace(store),
      EMAIL: { send } as unknown as Env['EMAIL'],
    })
    return send
  }

  it('sends a new message with the local Message-ID in provider and raw headers', async () => {
    const send = useEmailProvider('mcp-provider')

    const result = await sendMcpEmail(context(), {
      accountId,
      to: 'bob@example.com',
      subject: 'Hello',
      body: 'Hello',
    })

    expect(result.status).toBe('sent')
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      headers: { 'Message-ID': `<${result.messageId}@example.com>` },
    }))
    const stored = store.getEmail(result.messageId)!
    expect(stored.message_id).toBe(`${result.messageId}@example.com`)
    expect(JSON.parse(stored.raw_headers!)).toContainEqual({
      key: 'message-id',
      value: `<${result.messageId}@example.com>`,
    })
  })

  it('preserves an existing Chinese reply subject and the referenced thread', async () => {
    const send = useEmailProvider('mcp-reply-provider')
    const originalId = newId()
    seedMessage(originalId, {
      subject: '回复：Hello',
      messageId: '<original@example.com>',
      threadId: 'thread-1',
      emailReferences: JSON.stringify(['<root@example.com>']),
    })

    const result = await sendMcpEmailReply(context(), {
      accountId,
      emailId: originalId,
      body: 'Reply',
    })

    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      subject: '回复：Hello',
      headers: {
        'In-Reply-To': '<original@example.com>',
        References: '<root@example.com> <original@example.com>',
        'Message-ID': `<${result.messageId}@example.com>`,
      },
    }))
    const stored = store.getEmail(result.messageId)!
    expect(stored.thread_id).toBe('thread-1')
    expect(JSON.parse(stored.raw_headers!)).toEqual(expect.arrayContaining([
      { key: 'message-id', value: `<${result.messageId}@example.com>` },
      { key: 'in-reply-to', value: '<original@example.com>' },
      { key: 'references', value: '<root@example.com> <original@example.com>' },
    ]))
  })

  it('sends a stored draft with block line breaks and its local Message-ID', async () => {
    const send = useEmailProvider('mcp-draft-provider')
    const draftId = newId()
    seedMessage(draftId, {
      folder: 'draft',
      recipient: 'bob@example.com',
      body: '<p>Hello</p><p>Second</p>',
    })

    const result = await sendMcpEmail(context(), { accountId, draftId })

    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      text: 'Hello\n\nSecond',
      headers: { 'Message-ID': `<${draftId}@example.com>` },
    }))
    expect(JSON.parse(store.getEmail(draftId)!.raw_headers!)).toContainEqual({
      key: 'message-id',
      value: `<${draftId}@example.com>`,
    })
  })
})

describe('email file serving', () => {
  it('serves an owned attachment with ETag, range and safe headers', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const bytes = new TextEncoder().encode('0123456789')
    const attachmentId = await seedAttachment({ emailId: messageId, bytes, sha: 'abc123' })
    const path = `/files/${attachmentId}`

    const response = await call('GET', path)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''report.pdf")
    expect(response.headers.get('etag')).toBe('"abc123"')
    expect(await response.text()).toBe('0123456789')

    const cached = await call('GET', path, undefined)
    const conditional = await app().request(`/api/email${path}`, {
      headers: { 'if-none-match': '"abc123"' },
    }, env)
    expect(conditional.status).toBe(304)
    expect(cached.status).toBe(200)

    const ranged = await app().request(`/api/email${path}`, {
      headers: { range: 'bytes=2-5' },
    }, env)
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await ranged.text()).toBe('2345')

    const invalid = await app().request(`/api/email${path}`, {
      headers: { range: 'bytes=20-30' },
    }, env)
    expect(invalid.status).toBe(416)
  })

  it('does not serve another account attachment', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const attachmentId = await seedAttachment({ emailId: messageId })
    userId = newId()
    const response = await call('GET', `/files/${attachmentId}`)
    expect(response.status).toBe(404)
    expect((await errorOf(response)).code).toBe('email_attachment_not_found')

    const invalid = await call('GET', '/files/not-an-id')
    expect(invalid.status).toBe(404)
  })
})

describe('email filter routes', () => {
  it('returns rule match options and negation after create and list', async () => {
    const created = await call('POST', `/accounts/${accountId}/filters`, {
      name: 'Client exceptions',
      enabled: true,
      matchMode: 'any',
      conditions: [{ field: 'fromContains', value: '@client.example', negate: true }],
      actions: [{ type: 'markRead' }],
      stopProcessing: true,
    })
    expect(created.status).toBe(201)
    expect(await json<EmailFilter>(created)).toMatchObject({
      matchMode: 'any',
      conditions: [{ field: 'fromContains', value: '@client.example', negate: true }],
      stopProcessing: true,
    })

    const listed = await json<EmailFilter[]>(await call('GET', `/accounts/${accountId}/filters`))
    expect(listed[0]).toMatchObject({
      name: 'Client exceptions',
      matchMode: 'any',
      conditions: [{ field: 'fromContains', value: '@client.example', negate: true }],
      stopProcessing: true,
    })
  })
})

describe('email folder hierarchy routes', () => {
  it('creates nested folders, allows sibling names under different parents and rejects duplicates', async () => {
    const parent = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, {
      name: 'Projects',
      color: '#2563eb',
    }))
    expect(parent).toMatchObject({ parentId: null, color: '#2563eb', sortOrder: 0, unreadCount: 0 })

    const child = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, {
      name: 'Child',
      parentId: parent.id,
    }))
    expect(child).toMatchObject({ parentId: parent.id, color: null, sortOrder: 0 })

    const other = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, { name: 'Other' }))
    expect((await call('POST', `/accounts/${accountId}/folders`, { name: 'Child', parentId: other.id })).status)
      .toBe(201)

    const duplicate = await call('POST', `/accounts/${accountId}/folders`, { name: 'child', parentId: parent.id })
    expect(duplicate.status).toBe(409)
    expect((await errorOf(duplicate)).code).toBe('email_folder_exists')

    expect((await call('POST', `/accounts/${accountId}/folders`, { name: 'Bad color', color: 'not-a-color' })).status)
      .toBe(400)
    expect((await call('POST', `/accounts/${accountId}/folders`, { name: 'bad/name' })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/folders`, { name: 'Bad parent', parentId: newId() })).status)
      .toBe(404)

    const listed = await json<EmailFolder[]>(await call('GET', `/accounts/${accountId}/folders`))
    expect(listed.find((folder) => folder.id === child.id)).toMatchObject({ parentId: parent.id })
  })

  it('limits folder nesting to five levels', async () => {
    let parentId: string | null = null
    const ids: string[] = []
    for (let level = 0; level < 5; level++) {
      const body = parentId ? { name: `Level ${level}`, parentId } : { name: `Level ${level}` }
      const response = await call('POST', `/accounts/${accountId}/folders`, body)
      expect(response.status).toBe(201)
      parentId = (await json<EmailFolder>(response)).id
      ids.push(parentId)
    }
    const tooDeep = await call('POST', `/accounts/${accountId}/folders`, { name: 'Level 5', parentId })
    expect(tooDeep.status).toBe(400)
    const tooDeepMove = await call('PATCH', `/accounts/${accountId}/folders/${ids[0]}`, {
      parentId: ids[4],
    })
    expect(tooDeepMove.status).toBe(400)
  })

  it('moves folders while rejecting self, cycles, duplicates and system changes', async () => {
    const root = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, { name: 'Root' }))
    const child = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, {
      name: 'Child',
      parentId: root.id,
    }))
    await call('POST', `/accounts/${accountId}/folders`, { name: 'Sibling' })

    const self = await call('PATCH', `/accounts/${accountId}/folders/${child.id}`, { parentId: child.id })
    expect(self.status).toBe(400)
    const cycle = await call('PATCH', `/accounts/${accountId}/folders/${root.id}`, { parentId: child.id })
    expect(cycle.status).toBe(400)

    const moved = await call('PATCH', `/accounts/${accountId}/folders/${child.id}`, {
      parentId: null,
      color: '#059669',
      sortOrder: 4,
    })
    expect(moved.status).toBe(200)
    expect(await json<EmailFolder>(moved)).toMatchObject({
      parentId: null,
      color: '#059669',
      sortOrder: 4,
    })
    const cleared = await call('PATCH', `/accounts/${accountId}/folders/${child.id}`, { color: null })
    expect(cleared.status).toBe(200)
    expect((await json<EmailFolder>(cleared)).color).toBeNull()

    const duplicate = await call('PATCH', `/accounts/${accountId}/folders/${child.id}`, { name: 'sibling' })
    expect(duplicate.status).toBe(409)
    expect((await errorOf(duplicate)).code).toBe('email_folder_exists')

    const system = await call('PATCH', `/accounts/${accountId}/folders/inbox`, { color: '#2563eb' })
    expect(system.status).toBe(400)
    expect((await errorOf(system)).code).toBe('email_folder_reserved')

    const missing = await call('PATCH', `/accounts/${accountId}/folders/${newId()}`, { name: 'Gone' })
    expect(missing.status).toBe(404)
    expect((await errorOf(missing)).code).toBe('email_folder_not_found')

    const empty = await call('PATCH', `/accounts/${accountId}/folders/${child.id}`, {})
    expect(empty.status).toBe(400)
  })

  it('promotes children and moves messages when a nested folder is deleted', async () => {
    const parent = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, { name: 'Parent' }))
    const child = await json<EmailFolder>(await call('POST', `/accounts/${accountId}/folders`, {
      name: 'Child',
      parentId: parent.id,
    }))
    const messageId = newId()
    seedMessage(messageId, { folder: parent.id })

    expect((await call('DELETE', `/accounts/${accountId}/folders/${parent.id}`)).status).toBe(204)
    const folders = await json<EmailFolder[]>(await call('GET', `/accounts/${accountId}/folders`))
    expect(folders.find((folder) => folder.id === child.id)?.parentId).toBeNull()
    expect(store.getEmail(messageId)?.folder_id).toBe('inbox')
  })
})

describe('email tag routes', () => {
  it('creates, renames and deletes tags with duplicate and invalid name handling', async () => {
    expect(await json<EmailTag[]>(await call('GET', `/accounts/${accountId}/tags`))).toEqual([])

    const work = await json<EmailTag>(await call('POST', `/accounts/${accountId}/tags`, {
      name: 'work',
      color: '#2563eb',
    }))
    expect(work).toMatchObject({ name: 'work', color: '#2563eb', count: 0 })
    const meeting = await json<EmailTag>(await call('POST', `/accounts/${accountId}/tags`, { name: 'work/meeting' }))
    expect(meeting.name).toBe('work/meeting')

    const duplicate = await call('POST', `/accounts/${accountId}/tags`, { name: 'WORK' })
    expect(duplicate.status).toBe(409)
    expect((await errorOf(duplicate)).code).toBe('conflict')
    expect((await call('POST', `/accounts/${accountId}/tags`, { name: '   ' })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/tags`, { name: 'bad\\path' })).status).toBe(400)

    const renamed = await call('PATCH', `/accounts/${accountId}/tags/${work.id}`, { name: 'job' })
    expect(renamed.status).toBe(200)
    expect((await json<EmailTag>(renamed)).name).toBe('job')
    const conflict = await call('PATCH', `/accounts/${accountId}/tags/${work.id}`, { name: 'work/meeting' })
    expect(conflict.status).toBe(409)
    expect((await call('PATCH', `/accounts/${accountId}/tags/${newId()}`, { name: 'x' })).status).toBe(404)

    expect((await call('DELETE', `/accounts/${accountId}/tags/${meeting.id}`)).status).toBe(204)
    expect((await call('DELETE', `/accounts/${accountId}/tags/${meeting.id}`)).status).toBe(404)
  })

  it('attaches and detaches tags idempotently and filters list and search results', async () => {
    const tag = await json<EmailTag>(await call('POST', `/accounts/${accountId}/tags`, { name: 'inbox-tag' }))
    const messageId = newId()
    seedMessage(messageId)

    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, { tagId: tag.id })).status).toBe(204)
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, { tagId: tag.id })).status).toBe(204)
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, { path: 'inbox-tag' })).status).toBe(204)

    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, {})).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, { tagId: 'nope' })).status).toBe(400)
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/tags`, { path: 'missing' })).status)
      .toBe(404)
    expect((await call('POST', `/accounts/${accountId}/emails/${newId()}/tags`, { tagId: tag.id })).status).toBe(404)

    const listed = await json<EmailListResponse>(await call(
      'GET',
      `/accounts/${accountId}/emails?tag=inbox-tag`,
    ))
    expect(listed.totalCount).toBe(1)
    expect(listed.emails.map((email) => email.id)).toEqual([messageId])

    const searched = await json<EmailListResponse>(await call(
      'GET',
      `/accounts/${accountId}/search?tag=inbox-tag`,
    ))
    expect(searched.totalCount).toBe(1)
    expect((await call('GET', `/accounts/${accountId}/emails?tag=bad%5Cpath`)).status).toBe(400)

    const tags = await json<EmailTag[]>(await call('GET', `/accounts/${accountId}/tags`))
    expect(tags.find((entry) => entry.id === tag.id)?.count).toBe(1)

    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}/tags/${tag.id}`)).status).toBe(204)
    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}/tags/${tag.id}`)).status).toBe(204)
    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}/tags/${newId()}`)).status).toBe(404)
    expect((await call('DELETE', `/accounts/${accountId}/emails/${newId()}/tags/${tag.id}`)).status).toBe(404)

    const after = await json<EmailListResponse>(await call(
      'GET',
      `/accounts/${accountId}/emails?tag=inbox-tag`,
    ))
    expect(after.totalCount).toBe(0)

    expect((await call('DELETE', `/accounts/${accountId}/tags/${tag.id}`)).status).toBe(204)
    expect((await json<EmailListResponse>(await call(
      'GET',
      `/accounts/${accountId}/emails?tag=inbox-tag`,
    ))).totalCount).toBe(0)
  })

  it('keeps tags and stats owned by the account', async () => {
    userId = newId()
    expect((await call('GET', `/accounts/${accountId}/tags`)).status).toBe(404)
    expect((await call('GET', `/accounts/${accountId}/stats`)).status).toBe(404)
  })
})

describe('email stats route', () => {
  it('returns folder counts, overview totals and attachment bytes', async () => {
    const now = Date.now()
    seedMessage(newId(), {
      folder: 'inbox',
      date: now - 1_000,
      starred: true,
      hasAttachment: true,
    })
    const readInbox = newId()
    seedMessage(readInbox, { folder: 'inbox', date: now - 2 * 24 * 60 * 60 * 1000, read: true })
    seedMessage(newId(), { folder: 'sent', date: now - 2_000 })
    seedMessage(newId(), { folder: 'draft', date: now - 3_000 })
    const trashed = newId()
    seedMessage(trashed, { folder: 'inbox' })
    store.trashEmail(trashed)
    const attachmentId = await seedAttachment({ emailId: readInbox, bytes: new Uint8Array(7) })

    const response = await call('GET', `/accounts/${accountId}/stats`)
    expect(response.status).toBe(200)
    const stats = await json<EmailMailboxStats>(response)
    expect(stats).toMatchObject({
      total: 4,
      read: 3,
      unread: 1,
      starred: 1,
      withAttachments: 1,
      sent: 1,
      draft: 1,
      trash: 1,
      attachmentBytes: 7,
    })
    expect(stats.folders).toHaveLength(6)
    expect(stats.folders.find((folder) => folder.folderId === 'inbox')).toMatchObject({
      total: 2,
      read: 1,
      unread: 1,
      starred: 1,
      withAttachments: 1,
    })
    expect(stats.receivedLast7Days).toHaveLength(7)
    expect(stats.sentLast7Days).toHaveLength(7)
    expect(stats.receivedLast7Days.at(-1)?.count).toBe(1)
    expect(stats.sentLast7Days.at(-1)?.count).toBe(1)
    expect(count('SELECT COUNT(*) AS n FROM email_attachments WHERE id = ?', attachmentId)).toBe(1)
  })

  it('exposes delivery history on message detail and error metrics on stats', async () => {
    const messageId = newId()
    seedMessage(messageId, { folder: 'sent' })
    store.claimOperation('op-route-obs', 'hash', messageId)
    store.updateDelivery(messageId, 'pending', null)
    store.updateDelivery(messageId, 'failed', 'provider timeout')

    const detail = await call('GET', `/accounts/${accountId}/emails/${messageId}`)
    expect(detail.status).toBe(200)
    const message = await json<EmailMessage>(detail)
    expect(message.deliveryOperationId).toBe('op-route-obs')
    expect(message.deliveryEvents).toMatchObject([
      { status: 'pending', errorCategory: null, attempt: 1, operationId: 'op-route-obs' },
      { status: 'failed', errorCategory: 'timeout', attempt: 2, operationId: 'op-route-obs' },
    ])

    const statsResponse = await call('GET', `/accounts/${accountId}/stats`)
    expect(statsResponse.status).toBe(200)
    const stats = await json<EmailMailboxStats>(statsResponse)
    expect(stats.deliveryMetrics).toEqual({
      statuses: { pending: 1, failed: 1 },
      errorCategories: { timeout: 1 },
    })
  })
})

describe('email snooze route', () => {
  it('snoozes a message, hides it from the inbox and returns the stored time', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const until = Date.now() + 60 * 60 * 1000

    const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, {
      until: new Date(until).toISOString(),
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({
      id: messageId,
      snoozedUntil: new Date(until).toISOString(),
    })

    const list = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/emails?folder=inbox`))
    expect(list.totalCount).toBe(0)
    expect((await call('GET', `/accounts/${accountId}/emails/${messageId}`)).status).toBe(200)
    expect(store.getEmail(messageId)?.snoozed_until).toBe(until)
  })

  it('lists a snoozed message in the snoozed search and clears it again', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const until = Date.now() + 60 * 60 * 1000

    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until })).status).toBe(200)
    const snoozed = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/search?is_snoozed=1`))
    expect(snoozed.totalCount).toBe(1)
    expect(snoozed.emails[0]?.id).toBe(messageId)
    expect(snoozed.emails[0]?.snoozedUntil).toBe(new Date(until).toISOString())
    expect((await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/search?is_snoozed=0`))).totalCount).toBe(0)

    const cleared = await call('DELETE', `/accounts/${accountId}/emails/${messageId}/snooze`)
    expect(cleared.status).toBe(204)
    expect(store.getEmail(messageId)?.snoozed_until).toBeNull()
    expect((await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/search?is_snoozed=1`))).totalCount).toBe(0)
    expect((await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/emails?folder=inbox`))).totalCount).toBe(1)
  })

  it('reports a missing snoozed message when clearing it', async () => {
    expect((await call('DELETE', `/accounts/${accountId}/emails/${newId()}/snooze`)).status).toBe(404)
    const messageId = newId()
    seedMessage(messageId)
    userRole = 'member'
    expect((await call('DELETE', `/accounts/${accountId}/emails/${messageId}/snooze`)).status).toBe(403)
    userRole = 'owner'
  })

  it('accepts an epoch value and rejects past, distant and malformed times', async () => {
    const messageId = newId()
    seedMessage(messageId)

    const epoch = Date.now() + 60 * 60 * 1000
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until: epoch })).status).toBe(200)

    const past = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until: Date.now() - 1 })
    expect(past.status).toBe(400)
    expect((await errorOf(past)).code).toBe('bad_request')

    const distant = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, {
      until: Date.now() + EMAIL_SNOOZE_MAX_MS + 60 * 60 * 1000,
    })
    expect(distant.status).toBe(400)

    const malformed = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until: 'not-a-date' })
    expect(malformed.status).toBe(400)

    const missing = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, {})
    expect(missing.status).toBe(400)
  })

  it('refuses drafts, sent mail, trash and spam', async () => {
    const until = Date.now() + 60 * 60 * 1000
    for (const folder of ['draft', 'sent', 'trash', 'spam']) {
      const messageId = newId()
      seedMessage(messageId, { folder })
      const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until })
      expect(response.status).toBe(400)
      expect(store.getEmail(messageId)?.snoozed_until).toBeNull()
    }
  })

  it('requires the owner, the account and an existing message', async () => {
    const ownerId = userId
    const messageId = newId()
    seedMessage(messageId)
    const until = Date.now() + 60 * 60 * 1000

    userRole = 'member'
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until })).status).toBe(403)

    userRole = 'owner'
    userId = newId()
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/snooze`, { until })).status).toBe(404)

    userId = ownerId
    const missing = await call('POST', `/accounts/${accountId}/emails/${newId()}/snooze`, { until })
    expect(missing.status).toBe(404)
    expect((await errorOf(missing)).code).toBe('email_message_not_found')
  })
})

describe('email follow-up route', () => {
  it('sets and clears a reminder and marks the message important', async () => {
    const messageId = newId()
    seedMessage(messageId)
    const at = Date.now() + 60 * 60 * 1000

    const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, {
      at: new Date(at).toISOString(),
    })
    expect(response.status).toBe(200)
    expect(await json<EmailMessage>(response)).toMatchObject({
      important: true,
      followUpAt: new Date(at).toISOString(),
    })
    expect(store.getEmail(messageId)).toMatchObject({ important: 1, follow_up_at: at })

    const listed = await json<EmailListResponse>(await call('GET', `/accounts/${accountId}/search?is_followup=true`))
    expect(listed.emails.map((email) => email.id)).toEqual([messageId])

    const cleared = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at: null })
    expect(cleared.status).toBe(200)
    expect(await json<EmailMessage>(cleared)).toMatchObject({ important: true, followUpAt: null })
    expect(store.getEmail(messageId)?.follow_up_at).toBeNull()
  })

  it('accepts an epoch value and rejects past, distant, malformed and missing times', async () => {
    const messageId = newId()
    seedMessage(messageId)

    const epoch = Date.now() + 60 * 60 * 1000
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at: epoch })).status).toBe(200)

    const past = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at: Date.now() - 1 })
    expect(past.status).toBe(400)
    expect((await errorOf(past)).code).toBe('bad_request')

    const distant = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, {
      at: Date.now() + EMAIL_FOLLOW_UP_MAX_MS + 60 * 60 * 1000,
    })
    expect(distant.status).toBe(400)

    const malformed = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at: 'not-a-date' })
    expect(malformed.status).toBe(400)

    const missing = await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, {})
    expect(missing.status).toBe(400)
  })

  it('requires the owner, the account and an existing message', async () => {
    const ownerId = userId
    const messageId = newId()
    seedMessage(messageId)
    const at = Date.now() + 60 * 60 * 1000

    userRole = 'member'
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at })).status).toBe(403)

    userRole = 'owner'
    userId = newId()
    expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/follow-up`, { at })).status).toBe(404)

    userId = ownerId
    const missing = await call('POST', `/accounts/${accountId}/emails/${newId()}/follow-up`, { at })
    expect(missing.status).toBe(404)
    expect((await errorOf(missing)).code).toBe('email_message_not_found')
  })
})

describe('email attachment archive', () => {
  it('packs every stored attachment into one ZIP named after the subject', async () => {
    const messageId = newId()
    seedMessage(messageId, { subject: 'Quarterly report: Q4' })
    await seedAttachment({ emailId: messageId, filename: 'report.pdf' })
    await seedAttachment({ emailId: messageId, filename: 'notes.txt', mime: 'text/plain' })

    const response = await call('GET', `/accounts/${accountId}/emails/${messageId}/attachments.zip`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toContain(`${encodeURIComponent('Quarterly report_ Q4.zip')}`)
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(files).sort()).toEqual(['notes.txt', 'report.pdf'])
    expect(new TextDecoder().decode(files['notes.txt'])).toBe('hello attachment bytes')
  })

  it('answers 404 when the message has no stored files', async () => {
    const messageId = newId()
    seedMessage(messageId)
    expect((await call('GET', `/accounts/${accountId}/emails/${messageId}/attachments.zip`)).status).toBe(404)
    expect((await call('GET', `/accounts/${accountId}/emails/${newId()}/attachments.zip`)).status).toBe(404)
  })
})

const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query'
const PUBLIC_IMAGE_ADDRESS = '93.184.216.34'

function stubRemoteFetch(
  respond: (url: URL, init?: RequestInit) => Response | Promise<Response>,
  addresses: Record<string, { A?: string[]; AAAA?: string[] }> = {},
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = input instanceof Request ? input.url : String(input)
    if (raw.startsWith(`${DOH_ENDPOINT}?`)) {
      const url = new URL(raw)
      const hostname = url.searchParams.get('name') ?? ''
      const type = url.searchParams.get('type') === 'AAAA' ? 'AAAA' : 'A'
      const data = addresses[hostname]?.[type] ?? (type === 'A' ? [PUBLIC_IMAGE_ADDRESS] : [])
      const answerType = type === 'A' ? 1 : 28
      return new Response(JSON.stringify({ Answer: data.map((entry) => ({ type: answerType, data: entry })) }), {
        status: 200,
        headers: { 'content-type': 'application/dns-json' },
      })
    }
    return respond(new URL(raw), init)
  })
}

function targetFetchCalls(fetchMock: ReturnType<typeof vi.fn>): Array<[URL, RequestInit?]> {
  return fetchMock.mock.calls
    .filter(([input]) => !String(input).startsWith(DOH_ENDPOINT))
    .map(([input, init]) => [new URL(String(input)), init as RequestInit | undefined])
}

describe('email one-click unsubscribe', () => {
  const LIST_URL = 'https://lists.example.com/u/1'

  function seedUnsubscribable(id: string, url = LIST_URL, oneClick = true): void {
    seedMessage(id, {
      rawHeaders: JSON.stringify([
        { key: 'List-Unsubscribe', value: `<${url}>` },
        ...(oneClick ? [{ key: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' }] : []),
      ]),
    })
  }

  it('posts the one-click body to the address the message names', async () => {
    const messageId = newId()
    seedUnsubscribable(messageId)
    const fetchMock = stubRemoteFetch(vi.fn().mockResolvedValue(new Response('ok', { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/unsubscribe`, { url: LIST_URL })
      expect(response.status).toBe(200)
      expect(await json<{ ok: boolean }>(response)).toEqual({ ok: true })
      const targetCalls = targetFetchCalls(fetchMock)
      expect(targetCalls).toHaveLength(1)
      const [target, init] = targetCalls[0]!
      expect(target.toString()).toBe(LIST_URL)
      expect(init?.method).toBe('POST')
      expect(init?.body).toBe('List-Unsubscribe=One-Click')
      expect(init?.redirect).toBe('manual')
      expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses an address the message does not offer, unsafe addresses and private DNS answers', async () => {
    const respond = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }))
    const fetchMock = stubRemoteFetch(respond, { 'lists.example.com': { A: ['10.0.0.8'] } })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const messageId = newId()
      seedUnsubscribable(messageId)
      expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/unsubscribe`, { url: 'https://evil.example.net/u/1' })).status).toBe(400)

      const plainId = newId()
      seedUnsubscribable(plainId, LIST_URL, false)
      expect((await call('POST', `/accounts/${accountId}/emails/${plainId}/unsubscribe`, { url: LIST_URL })).status).toBe(400)

      const privateId = newId()
      seedUnsubscribable(privateId, 'https://127.0.0.1/u/1')
      expect((await call('POST', `/accounts/${accountId}/emails/${privateId}/unsubscribe`, { url: 'https://127.0.0.1/u/1' })).status).toBe(400)

      const customPortId = newId()
      const customPortUrl = 'https://lists.example.com:8443/u/1'
      seedUnsubscribable(customPortId, customPortUrl)
      expect((await call('POST', `/accounts/${accountId}/emails/${customPortId}/unsubscribe`, { url: customPortUrl })).status).toBe(400)

      expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/unsubscribe`, { url: LIST_URL })).status).toBe(400)
      expect(respond).not.toHaveBeenCalled()
      expect((await call('POST', `/accounts/${accountId}/emails/${messageId}/unsubscribe`, {})).status).toBe(400)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a refused unsubscribe request', async () => {
    const messageId = newId()
    seedUnsubscribable(messageId)
    vi.stubGlobal('fetch', stubRemoteFetch(vi.fn().mockResolvedValue(new Response('nope', { status: 403 }))))
    try {
      const response = await call('POST', `/accounts/${accountId}/emails/${messageId}/unsubscribe`, { url: LIST_URL })
      expect(response.status).toBe(502)
      expect((await errorOf(response)).code).toBe('email_unsubscribe_failed')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('email remote image proxy', () => {
  it('refuses plain http, private hosts, non-default ports and private DNS answers', async () => {
    const respond = vi.fn()
    vi.stubGlobal('fetch', stubRemoteFetch(respond, { 'private.example.com': { A: ['10.0.0.9'] } }))
    try {
      for (const target of [
        'http://images.example.com/a.png',
        'https://127.0.0.1/a.png',
        'https://localhost/a.png',
        'https://intranet/a.png',
        'https://images.example.com:8443/a.png',
        'https://user:pass@images.example.com/a.png',
        'https://private.example.com/a.png',
      ]) {
        const response = await call('GET', `/images?url=${encodeURIComponent(target)}`)
        expect(response.status, target).toBe(400)
      }
      expect(respond).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('streams an image through the server and rejects other content', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71])
    const fetchMock = stubRemoteFetch(vi.fn()
      .mockResolvedValueOnce(new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '4' },
      }))
      .mockResolvedValueOnce(new Response('<html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const ok = await call('GET', `/images?url=${encodeURIComponent('https://images.example.com/a.png')}`)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toBe('image/png')
      expect(ok.headers.get('cache-control')).toBe('private, max-age=86400')
      expect(new Uint8Array(await ok.arrayBuffer())).toEqual(bytes)

      const wrong = await call('GET', `/images?url=${encodeURIComponent('https://images.example.com/a.html')}`)
      expect(wrong.status).toBe(415)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('revalidates every redirect target at the DNS layer', async () => {
    const respond = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://private.example.com/a.png' } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/b.png' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }))
    const fetchMock = stubRemoteFetch(respond, { 'private.example.com': { A: ['169.254.169.254'] } })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const denied = await call('GET', `/images?url=${encodeURIComponent('https://images.example.com/a.png')}`)
      expect(denied.status).toBe(502)
      expect(respond).toHaveBeenCalledTimes(1)

      const allowed = await call('GET', `/images?url=${encodeURIComponent('https://images.example.com/a.png')}`)
      expect(allowed.status).toBe(200)
      expect(respond).toHaveBeenCalledTimes(3)
      expect(respond.mock.calls[2]?.[0].toString()).toBe('https://cdn.example.com/b.png')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
