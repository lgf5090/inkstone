// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_BODY_MAX_BYTES, type EmailAccountSettings, type EmailVacationSettings } from '../../src/shared/email/model'
import type { Env } from '../../src/worker/env'
import {
  createEmailAccount,
  getEmailAccount,
  type EmailAccountRow,
} from '../../src/worker/email/account-store'
import { loadEmailAttachments } from '../../src/worker/email/attachments'
import {
  clampInboundDate,
  extractInboundMessageIds,
  formatAddressList,
  handleMailboxInbound,
  MAX_MAILBOX_INBOUND_BYTES,
  normalizeEnvelopeAddress,
  readRawWithCap,
} from '../../src/worker/email/mailbox'
import type { MailboxInboundResult } from '../../src/worker/email/mailbox'
import { getEmailRawMimeMetadata, readEmailRawMime } from '../../src/worker/email/raw-mime'
import { testBindings, testR2Bucket, type TestR2Bucket } from '../doubles/bindings'
import { safeAttachmentMime } from '../../src/worker/lib/image'
import {
  mailboxHarness,
  seedUser,
  testDatabase,
  type MailboxHarness,
  type TestDatabase,
} from '../fixtures/email/harness'
import { buildMime, executionContext, forwardedMail, type ForwardedMailInput } from '../fixtures/email/mime'

const USER = 'owner-user'
const ACCOUNT = 'account-1'
const ADDRESS = 'me@example.com'

let database: TestDatabase
let harness: MailboxHarness
let r2: TestR2Bucket
let env: Env
let account: EmailAccountRow

beforeEach(async () => {
  database = testDatabase()
  seedUser(database.sqlite, USER, 'owner')
  harness = mailboxHarness()
  r2 = testR2Bucket()
  env = testBindings(database.db, { EMAIL_MAILBOX: harness.namespace, FILES: r2 })
  account = await createEmailAccount(database.db, {
    id: ACCOUNT,
    userId: USER,
    address: ADDRESS,
    displayName: 'Me',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function deliver(input: ForwardedMailInput): Promise<MailboxInboundResult> {
  return handleMailboxInbound(forwardedMail(input), account, env, executionContext())
}

function inbox() {
  const mailbox = harness.store(ACCOUNT)
  return mailbox.getEmails({ folder: 'inbox' }).map((row) => mailbox.getEmail(row.id)!)
}

async function setSettings(settings: EmailAccountSettings): Promise<void> {
  await database.db.prepare(`UPDATE email_accounts SET settings = ?1 WHERE id = ?2`)
    .bind(JSON.stringify(settings), ACCOUNT).run()
  account = (await getEmailAccount(database.db, USER, ACCOUNT))!
}

interface SentMail {
  to: string
  from: string | { email: string; name: string }
  subject: string
  text: string
  html: string
  headers: Record<string, string>
}

function vacation(overrides: Partial<EmailVacationSettings> = {}): EmailVacationSettings {
  return {
    enabled: true,
    start: null,
    end: null,
    subject: '',
    body: 'I am away and will reply when I am back.',
    ...overrides,
  }
}

function sendingEnv(): ReturnType<typeof vi.fn> {
  const send = vi.fn(async () => ({ messageId: 'vacation-reply@example.com' }))
  env = testBindings(database.db, {
    EMAIL_MAILBOX: harness.namespace,
    FILES: r2,
    EMAIL: { send } as unknown as Env['EMAIL'],
  })
  return send
}

function sentMail(send: ReturnType<typeof vi.fn>, index = 0): SentMail {
  return send.mock.calls[index]![0] as SentMail
}

describe('the inbound mailbox handler', () => {
  it('stores an HTML alternative, decodes the subject and keeps the envelope recipient', async () => {
    const raw = buildMime({
      to: ADDRESS,
      from: 'Alice <alice@example.com>',
      subject: '=?utf-8?B?Q2Fmw6kgcnVu?=',
      messageId: '<html@example.com>',
      text: 'Plain body',
      html: '<p>HTML body</p>',
    })

    expect(await deliver({ to: ADDRESS, raw })).toBe('created')

    const [row] = inbox()
    expect(row).toBeDefined()
    expect(row!.subject).toBe('Café run')
    expect(row!.sender).toBe('Alice <alice@example.com>')
    expect(row!.recipient).toBe(ADDRESS)
    expect(row!.body).toBe('<p>HTML body</p>')
    expect(row!.body_source).toBeNull()
    expect(row!.message_id).toBe('html@example.com')
    expect(row!.read).toBe(0)
    expect(row!.size).toBe(new TextEncoder().encode(raw).byteLength)
    const rawMeta = await getEmailRawMimeMetadata(database.db, USER, ACCOUNT, row!.id)
    expect(rawMeta).not.toBeNull()
    expect(await readEmailRawMime(env, rawMeta!)).toEqual(new TextEncoder().encode(raw))
    const headers = JSON.parse(row!.raw_headers!) as { key: string; value: string }[]
    expect(headers.some((header) => header.key === 'subject' && header.value.includes('Q2Fmw6kgcnVu'))).toBe(true)
    expect(headers).toContainEqual({ key: 'message-id', value: '<html@example.com>' })
    const notification = database.sqlite.prepare(
      `SELECT title, body, link FROM chat_notifications WHERE user_id = ?1`,
    ).get(USER) as { title: string; body: string; link: string }
    expect(notification).toEqual({
      title: 'Café run',
      body: 'Alice <alice@example.com>',
      link: `email:${ACCOUNT}:${row!.id}`,
    })
  })

  it('drops sender supplied authentication verdict headers before storing raw headers', async () => {
    const raw = buildMime({
      to: ADDRESS,
      messageId: '<forged-auth@example.com>',
      text: 'Forged authentication results',
      extraHeaders: {
        'Authentication-Results': 'mx.example; spf=pass dkim=pass dmarc=pass',
        'Received-SPF': 'pass',
        'ARC-Authentication-Results': 'mx.example; dmarc=pass',
        'X-Inkstone-Authentication-Results': 'spf=pass',
      },
    })
    expect(await deliver({ to: ADDRESS, raw })).toBe('created')
    const [row] = inbox()
    const headers = JSON.parse(row!.raw_headers!) as { key: string; value: string }[]
    expect(headers.some((header) => /auth|spf|dmarc/i.test(header.key))).toBe(false)
    expect(headers.some((header) => header.key.toLowerCase() === 'to')).toBe(true)
  })

  it('rolls back stored raw MIME when the mailbox rejects the message', async () => {
    const raw = buildMime({ to: ADDRESS, messageId: '<rollback@example.com>', text: 'Retry me' })
    vi.spyOn(harness.store(ACCOUNT), 'createEmail').mockReturnValueOnce(false)
    await expect(deliver({ to: ADDRESS, raw })).rejects.toThrow('did not accept')
    expect(inbox()).toEqual([])
    expect(r2.objects.size).toBe(0)
    expect(await database.db.prepare('SELECT COUNT(*) AS total FROM email_raw_messages').first()).toEqual({ total: 0 })
    expect(harness.store(ACCOUNT).claimInbound('rollback@example.com', Date.now())).toBe(true)
  })

  it('stores a text-only body when the message has no HTML part', async () => {
    await deliver({ to: ADDRESS, raw: buildMime({ to: ADDRESS, messageId: '<text@example.com>', text: 'Just text' }) })

    const [row] = inbox()
    expect(row!.body).toBe('Just text\n')
  })

  // PostalMime keeps the final line break when a body part ends with the message.
  it.each([
    { part: 'HTML', body: { html: 'x'.repeat(EMAIL_BODY_MAX_BYTES - 1) } },
    { part: 'plain-text', body: { text: 'x'.repeat(EMAIL_BODY_MAX_BYTES - 1) } },
  ] as const)('accepts a parsed $part body at the 1 MiB boundary', async ({ body }) => {
    expect(await deliver({
      to: ADDRESS,
      raw: buildMime({ to: ADDRESS, messageId: '<boundary@example.com>', ...body }),
    })).toBe('created')

    const [summary] = inbox()
    expect(summary).toBeDefined()
    const row = harness.store(ACCOUNT).getEmail(summary!.id)
    expect(new TextEncoder().encode(row!.body).byteLength).toBe(EMAIL_BODY_MAX_BYTES)
  })

  it.each([
    { part: 'HTML', body: { html: 'é'.repeat(EMAIL_BODY_MAX_BYTES / 2 + 1), text: 'Small text' } },
    { part: 'plain-text', body: { text: 'é'.repeat(EMAIL_BODY_MAX_BYTES / 2 + 1), html: '<p>Small HTML</p>' } },
  ] as const)('rejects an oversized $part body without claiming or storing it', async ({ part, body }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const messageId = `<oversized-${part}@example.com>`
    const message = forwardedMail({
      to: ADDRESS,
      raw: buildMime({ to: ADDRESS, messageId, ...body }),
    })
    const reject = vi.spyOn(message, 'setReject')

    expect(await handleMailboxInbound(message, account, env, executionContext())).toBe('dropped')

    expect(reject).toHaveBeenCalledTimes(1)
    expect(reject).toHaveBeenCalledWith(`The inbound message body exceeds the ${EMAIL_BODY_MAX_BYTES}-byte limit`)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('parsed body exceeds'))
    expect(harness.store(ACCOUNT).claimInbound(`oversized-${part}@example.com`, Date.now())).toBe(true)
    const row = harness.sqlite(ACCOUNT).prepare('SELECT COUNT(*) AS total FROM email_messages').get() as { total: number }
    expect(Number(row.total)).toBe(0)
  })

  it('persists attachments under the mail prefix with a locked row for the message', async () => {
    const content = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52])
    await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<attachment@example.com>',
        text: 'See attached',
        attachments: [{
          filename: 'report.pdf',
          mime: 'application/pdf',
          content,
          contentId: 'report-1',
          disposition: 'attachment',
        }],
      }),
    })

    const [row] = inbox()
    expect(row!.has_attachment).toBe(1)
    expect(row!.attachments_skipped).toBe(0)

    const stored = await database.db.prepare(
      `SELECT account_id, locked, object_key, content_id, disposition
         FROM email_attachments WHERE user_id = ?1 AND email_id = ?2`,
    ).bind(USER, row!.id).first<{
      account_id: string
      locked: number
      object_key: string
      content_id: string | null
      disposition: string | null
    }>()
    expect(stored).not.toBeNull()
    expect(stored!.account_id).toBe(ACCOUNT)
    expect(stored!.locked).toBe(1)
    expect(stored!.content_id).toBe('<report-1>')
    expect(stored!.disposition).toBe('attachment')
    expect(stored!.object_key.startsWith('mail/')).toBe(true)
    expect(r2.objects.get(stored!.object_key)).toEqual(content)

    const attachments = await loadEmailAttachments(database.db, USER, [row!.id])
    expect(attachments.get(row!.id)).toHaveLength(1)
    expect(attachments.get(row!.id)![0]!.filename).toBe('report.pdf')
  })

  it('keeps the message but skips attachments and original MIME when R2 is not configured', async () => {
    env = testBindings(database.db, { EMAIL_MAILBOX: harness.namespace })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<no-r2@example.com>',
        text: 'No blob storage',
        attachments: [{ filename: 'notes.txt', content: 'hello' }],
      }),
    })

    expect(result).toBe('created')
    const [row] = inbox()
    expect(row!.attachments_skipped).toBe(1)
    expect(row!.has_attachment).toBe(0)
    expect(await getEmailRawMimeMetadata(database.db, USER, ACCOUNT, row!.id)).toBeNull()
    const attachments = await database.db.prepare(
      `SELECT COUNT(*) AS total FROM email_attachments WHERE user_id = ?1`,
    ).bind(USER).first<{ total: number }>()
    expect(Number(attachments!.total)).toBe(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('R2'))
  })

  it('files a redelivered Message-ID once and returns duplicate', async () => {
    const raw = buildMime({ to: ADDRESS, messageId: '<same@example.com>', text: 'Once' })

    expect(await deliver({ to: ADDRESS, raw })).toBe('created')
    expect(await deliver({ to: ADDRESS, raw })).toBe('duplicate')
    expect(inbox()).toHaveLength(1)
  })

  it('deduplicates bracketed and bare forms under the canonical Message-ID', async () => {
    const bracketed = buildMime({ to: ADDRESS, messageId: '<canonical@example.com>', text: 'Once' })
    const bare = buildMime({ to: ADDRESS, messageId: 'canonical@example.com', text: 'Once' })

    expect(await deliver({ to: ADDRESS, raw: bracketed })).toBe('created')
    expect(await deliver({ to: ADDRESS, raw: bare })).toBe('duplicate')
    expect(inbox()).toHaveLength(1)
    expect(inbox()[0]!.message_id).toBe('canonical@example.com')
  })

  it('falls back to a digest of the raw message when Message-ID is missing', async () => {
    const raw = buildMime({ to: ADDRESS, messageId: null, text: 'No id' })

    expect(await deliver({ to: ADDRESS, raw })).toBe('created')
    expect(await deliver({ to: ADDRESS, raw })).toBe('duplicate')
    expect(inbox()).toHaveLength(1)
    expect(inbox()[0]!.message_id).toBeNull()
  })

  it('drops a self-sent message without claiming it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const raw = buildMime({ to: ADDRESS, from: `Me <${ADDRESS}>`, messageId: '<self@example.com>', text: 'Loop' })

    expect(await deliver({ to: ADDRESS, from: ADDRESS, raw })).toBe('dropped')
    expect(inbox()).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('own mailbox'))
    expect(harness.store(ACCOUNT).claimInbound('self@example.com', Date.now())).toBe(true)
  })

  it('rejects a message over the raw ceiling before reading the stream', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(deliver({
      to: ADDRESS,
      raw: buildMime({ to: ADDRESS, text: 'Too big' }),
      rawSize: MAX_MAILBOX_INBOUND_BYTES + 1,
    })).rejects.toThrow('size limit')
    expect(inbox()).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ceiling'))
  })

  it('stops reading a stream that grows past the cap', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6))
        controller.enqueue(new Uint8Array(6))
        controller.close()
      },
    })
    expect(await readRawWithCap(stream, 10)).toBeNull()
  })

  it('threads by the first reference, then by In-Reply-To', async () => {
    await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<child@example.com>',
        inReplyTo: '<parent@example.com>',
        references: '<root@example.com> <parent@example.com>',
        text: 'Reply',
      }),
    })
    await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<other@example.com>',
        inReplyTo: '<parent@example.com>',
        subject: 'Another reply',
        text: 'Second',
      }),
    })

    const rows = inbox()
    const threaded = rows.find((row) => row.message_id === 'child@example.com')!
    expect(threaded.thread_id).toBe('root@example.com')
    expect(threaded.in_reply_to).toBe('parent@example.com')
    expect(JSON.parse(threaded.email_references!)).toEqual(['root@example.com', 'parent@example.com'])

    const second = rows.find((row) => row.message_id === 'other@example.com')!
    expect(second.thread_id).toBe('parent@example.com')
  })

  it('inherits mute state for replies and suppresses their notifications', async () => {
    harness.store(ACCOUNT).createEmail('inbox', {
      id: 'muted-parent',
      subject: 'Quiet thread',
      sender: 'Alice <alice@example.com>',
      recipient: ADDRESS,
      date: Date.now() - 60_000,
      body: 'Earlier',
      threadId: 'quiet-thread',
      messageId: '<quiet-parent@example.com>',
    })
    expect(harness.store(ACCOUNT).muteThread('quiet-thread', true)).toBe(1)

    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'alice@example.com',
        subject: 'Re: Quiet thread',
        messageId: '<quiet-child@example.com>',
        inReplyTo: '<quiet-parent@example.com>',
        text: 'Still quiet',
      }),
    })
    const muted = inbox().find((row) => row.message_id === 'quiet-child@example.com')!
    expect(muted).toMatchObject({ thread_id: 'quiet-thread', muted: 1 })
    const mutedNotifications = database.sqlite.prepare(
      `SELECT COUNT(*) AS total FROM chat_notifications WHERE user_id = ?1 AND link = ?2`,
    ).get(USER, `email:${ACCOUNT}:${muted.id}`) as { total: number }
    expect(Number(mutedNotifications.total)).toBe(0)

    expect(harness.store(ACCOUNT).muteThread('quiet-thread', false)).toBe(2)
    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'alice@example.com',
        subject: 'Re: Quiet thread',
        messageId: '<loud-child@example.com>',
        inReplyTo: '<quiet-parent@example.com>',
        text: ' audible again',
      }),
    })
    const unmuted = inbox().find((row) => row.message_id === 'loud-child@example.com')!
    expect(unmuted.muted).toBe(0)
    const notification = database.sqlite.prepare(
      `SELECT link FROM chat_notifications WHERE user_id = ?1 AND link = ?2`,
    ).get(USER, `email:${ACCOUNT}:${unmuted.id}`) as { link: string } | undefined
    expect(notification?.link).toBe(`email:${ACCOUNT}:${unmuted.id}`)
  })

  it('falls back to the subject and participants, then to its own Message-ID', async () => {
    harness.store(ACCOUNT).createEmail('inbox', {
      id: 'earlier',
      subject: 'Re: Hello',
      sender: 'Alice <alice@example.com>',
      recipient: ADDRESS,
      date: Date.now() - 60_000,
      body: 'Earlier',
      threadId: 'thread-1',
      messageId: '<earlier@example.com>',
    })

    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', subject: 'Hello', messageId: '<fallback@example.com>', text: 'Same thread' }),
    })
    await deliver({
      to: ADDRESS,
      from: 'bob@example.com',
      raw: buildMime({ to: ADDRESS, from: 'bob@example.com', subject: 'Unrelated', messageId: '<fresh@example.com>', text: 'New thread' }),
    })

    const rows = inbox()
    expect(rows.find((row) => row.message_id === 'fallback@example.com')!.thread_id).toBe('thread-1')
    expect(rows.find((row) => row.message_id === 'fresh@example.com')!.thread_id).toBe('fresh@example.com')
  })

  it.each([
    { subject: '回复：Hello', index: 0 },
    { subject: '转发：Hello', index: 1 },
    { subject: 'RE:Hello', index: 2 },
  ])('matches a normalized $subject subject to an existing thread', async ({ subject, index }) => {
    const mailbox = harness.store(ACCOUNT)
    const threadId = `subject-thread-${index}`
    expect(mailbox.createEmail('inbox', {
      id: `subject-original-${index}`,
      subject: 'Hello',
      sender: 'Alice <alice@example.com>',
      recipient: ADDRESS,
      date: Date.now() - 60_000,
      body: 'Earlier',
      threadId,
      messageId: `subject-original-${index}@example.com`,
    })).toBe(true)

    expect(await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'alice@example.com',
        subject,
        messageId: `<subject-reply-${index}@example.com>`,
        text: 'Same thread',
      }),
    })).toBe('created')

    expect(inbox().find((row) => row.message_id === `subject-reply-${index}@example.com`)!.thread_id).toBe(threadId)
  })

  it('joins a reply to the stored thread behind its referenced Message-ID', async () => {
    const mailbox = harness.store(ACCOUNT)
    expect(mailbox.createEmail('sent', {
      id: 'sent-1',
      subject: 'Product roadmap',
      sender: ADDRESS,
      recipient: 'alan@example.com',
      date: Date.now() - 60_000,
      body: 'Roadmap',
      threadId: 'sent-1',
      messageId: 'sent-1@example.com',
    })).toBe(true)

    expect(await deliver({
      to: ADDRESS,
      from: 'alan@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'alan@example.com',
        subject: 'Re: Product roadmap',
        messageId: '<reply-1@example.com>',
        inReplyTo: '<sent-1@example.com>',
        references: '<sent-1@example.com>',
        text: 'Looks good',
      }),
    })).toBe('created')

    const thread = mailbox.getThreadEmails('sent-1')
    expect(thread.map((row) => row.subject)).toEqual(['Product roadmap', 'Re: Product roadmap'])
    expect(inbox().find((row) => row.message_id === 'reply-1@example.com')!.thread_id).toBe('sent-1')
  })

  it('joins a reply that references an inbound Message-ID stored with brackets', async () => {
    const mailbox = harness.store(ACCOUNT)
    expect(mailbox.createEmail('inbox', {
      id: 'in-1',
      subject: 'Quarterly plan',
      sender: 'Grace <grace@example.com>',
      recipient: ADDRESS,
      date: Date.now() - 60_000,
      body: 'Plan',
      threadId: '<in-1@example.com>',
      messageId: '<in-1@example.com>',
    })).toBe(true)

    expect(await deliver({
      to: ADDRESS,
      from: 'grace@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'grace@example.com',
        subject: 'Re: Quarterly plan',
        messageId: '<reply-2@example.com>',
        inReplyTo: '<in-1@example.com>',
        references: '<in-1@example.com>',
        text: 'Approved',
      }),
    })).toBe('created')

    expect(inbox().find((row) => row.message_id === 'reply-2@example.com')!.thread_id).toBe('<in-1@example.com>')
  })

  it('clamps an invalid, pre-1970 or future Date header to the receive time', async () => {
    const before = Date.now()
    const cases = [
      ['future', '2999-01-01T00:00:00Z'],
      ['invalid', 'not a date'],
      ['ancient', '1969-12-31T23:59:59Z'],
    ] as const
    for (const [subject, date] of cases) {
      await deliver({
        to: ADDRESS,
        raw: buildMime({ to: ADDRESS, subject, date, messageId: `<${subject}@example.com>`, text: subject }),
      })
    }
    await deliver({
      to: ADDRESS,
      raw: buildMime({ to: ADDRESS, subject: 'past', date: '2024-05-01T10:00:00Z', messageId: '<past@example.com>', text: 'past' }),
    })

    const rows = inbox()
    for (const [subject] of cases) {
      const row = rows.find((entry) => entry.subject === subject)!
      expect(row.date).toBeGreaterThanOrEqual(before)
    }
    expect(rows.find((entry) => entry.subject === 'past')!.date).toBe(Date.parse('2024-05-01T10:00:00Z'))
  })

  it('queues one auto-draft job by default without creating a draft', async () => {
    await deliver({ to: ADDRESS, raw: buildMime({ to: ADDRESS, subject: 'Draft me', messageId: '<auto@example.com>', text: 'Hello' }) })

    const jobs = await database.db.prepare(
      `SELECT account_id, message_id, thread_id, status FROM email_auto_draft_jobs WHERE user_id = ?1`,
    ).bind(USER).all<{ account_id: string; message_id: string; thread_id: string; status: string }>()
    expect(jobs.results).toHaveLength(1)
    expect(jobs.results[0]).toMatchObject({
      account_id: ACCOUNT,
      message_id: inbox()[0]!.id,
      thread_id: 'auto@example.com',
      status: 'queued',
    })
    expect(harness.store(ACCOUNT).getEmails({ folder: 'draft' })).toHaveLength(0)
  })

  it('does not queue auto-draft when the account opted out or the message is automated', async () => {
    await database.db.prepare(`UPDATE email_accounts SET settings = ?1 WHERE id = ?2`)
      .bind(JSON.stringify({ autoDraft: false }), ACCOUNT).run()
    account = (await getEmailAccount(database.db, USER, ACCOUNT))!
    await deliver({ to: ADDRESS, raw: buildMime({ to: ADDRESS, messageId: '<off@example.com>', text: 'Off' }) })

    await database.db.prepare(`UPDATE email_accounts SET settings = '{}' WHERE id = ?1`).bind(ACCOUNT).run()
    account = (await getEmailAccount(database.db, USER, ACCOUNT))!
    await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<auto-reply@example.com>',
        extraHeaders: { 'Auto-Submitted': 'auto-replied' },
        text: 'Out of office',
      }),
    })
    await deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<bulk@example.com>',
        extraHeaders: { Precedence: 'bulk' },
        text: 'Newsletter',
      }),
    })

    const jobs = await database.db.prepare(
      `SELECT COUNT(*) AS total FROM email_auto_draft_jobs WHERE user_id = ?1`,
    ).bind(USER).first<{ total: number }>()
    expect(Number(jobs!.total)).toBe(0)
  })

  it('releases the claim and removes attachments when the mailbox refuses the message', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    harness.sqlite(ACCOUNT).exec(`DELETE FROM email_folders WHERE id = 'inbox'`)

    await expect(deliver({
      to: ADDRESS,
      raw: buildMime({
        to: ADDRESS,
        messageId: '<failure@example.com>',
        text: 'Fails',
        attachments: [{ filename: 'lost.txt', content: 'bytes' }],
      }),
    })).rejects.toThrow('did not accept')

    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be stored'), expect.any(Error))
    expect(r2.objects.size).toBe(0)
    const attachments = await database.db.prepare(
      `SELECT COUNT(*) AS total FROM email_attachments WHERE user_id = ?1`,
    ).bind(USER).first<{ total: number }>()
    expect(Number(attachments!.total)).toBe(0)
    expect(harness.store(ACCOUNT).claimInbound('failure@example.com', Date.now())).toBe(true)
  })

  it('sends one vacation reply per sender inside the window', async () => {
    const send = sendingEnv()
    await setSettings({ vacation: vacation({ start: Date.now() - 60_000, end: Date.now() + 3_600_000 }) })

    expect(await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'Alice <alice@example.com>',
        subject: 'Lunch?',
        messageId: '<vacation-1@example.com>',
        text: 'Are you around?',
      }),
    })).toBe('created')

    expect(send).toHaveBeenCalledTimes(1)
    const mail = sentMail(send)
    expect(mail.to).toBe('alice@example.com')
    expect(mail.from).toEqual({ email: ADDRESS, name: 'Me' })
    expect(mail.subject).toBe('Auto: Lunch?')
    expect(mail.text).toBe('I am away and will reply when I am back.')
    expect(mail.html).toContain('I am away')
    expect(mail.headers).toMatchObject({
      'Auto-Submitted': 'auto-replied',
      'In-Reply-To': '<vacation-1@example.com>',
    })
    const sentRows = harness.store(ACCOUNT).getEmails({ folder: 'sent' })
    expect(sentRows).toHaveLength(1)
    expect(sentRows[0]).toMatchObject({
      subject: 'Auto: Lunch?',
      recipient: 'alice@example.com',
      delivery_status: 'sent',
    })
    const storedReply = harness.store(ACCOUNT).getEmail(sentRows[0]!.id)!
    expect(mail.headers['Message-ID']).toBe(`<${storedReply.message_id}>`)
    expect(JSON.parse(storedReply.raw_headers!)).toContainEqual({
      key: 'message-id',
      value: `<${storedReply.message_id}>`,
    })

    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', subject: 'One more', messageId: '<vacation-2@example.com>', text: 'Ping' }),
    })
    expect(send).toHaveBeenCalledTimes(1)

    await deliver({
      to: ADDRESS,
      from: 'bob@example.com',
      raw: buildMime({ to: ADDRESS, from: 'bob@example.com', subject: 'Hello', messageId: '<vacation-3@example.com>', text: 'Hi' }),
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(sentMail(send, 1).to).toBe('bob@example.com')
  })

  it('uses the configured vacation subject and only safe threading headers', async () => {
    const send = sendingEnv()
    await setSettings({ vacation: vacation({ subject: 'Out of office', body: 'Back on Monday' }) })

    await deliver({
      to: ADDRESS,
      from: 'carol@example.com',
      raw: buildMime({ to: ADDRESS, from: 'carol@example.com', subject: 'Hello', messageId: null, text: 'Hi' }),
    })

    const mail = sentMail(send)
    expect(mail.subject).toBe('Out of office')
    expect(mail.text).toBe('Back on Monday')
    expect(mail.headers).toMatchObject({
      'Auto-Submitted': 'auto-replied',
      'Message-ID': expect.stringMatching(/^<[^<>]+@example\.com>$/),
    })
    expect(mail.headers).not.toHaveProperty('In-Reply-To')
  })

  it('does not reply while disabled, outside the window or without a body', async () => {
    const send = sendingEnv()
    const now = Date.now()

    await setSettings({ vacation: vacation({ enabled: false }) })
    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-off@example.com>', text: 'Hi' }),
    })

    await setSettings({ vacation: vacation({ start: now - 120_000, end: now - 60_000 }) })
    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-past@example.com>', text: 'Hi' }),
    })

    await setSettings({ vacation: vacation({ start: now + 60_000, end: now + 120_000 }) })
    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-future@example.com>', text: 'Hi' }),
    })

    await setSettings({ vacation: vacation({ body: '   ' }) })
    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-empty@example.com>', text: 'Hi' }),
    })

    expect(send).not.toHaveBeenCalled()
  })

  it('never replies to automated, bulk, junk, daemon, blocked or self mail', async () => {
    const send = sendingEnv()
    await setSettings({ vacation: vacation() })
    harness.store(ACCOUNT).addBlockedSender('spam@example.com')

    await deliver({
      to: ADDRESS,
      from: 'auto@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'auto@example.com',
        messageId: '<vacation-auto@example.com>',
        extraHeaders: { 'Auto-Submitted': 'auto-replied' },
        text: 'Away',
      }),
    })
    await deliver({
      to: ADDRESS,
      from: 'bulk@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'bulk@example.com',
        messageId: '<vacation-bulk@example.com>',
        extraHeaders: { Precedence: 'bulk' },
        text: 'Newsletter',
      }),
    })
    await deliver({
      to: ADDRESS,
      from: 'junk@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'junk@example.com',
        messageId: '<vacation-junk@example.com>',
        extraHeaders: { Precedence: 'junk' },
        text: 'Promotion',
      }),
    })
    await deliver({
      to: ADDRESS,
      from: 'mailer-daemon@example.com',
      raw: buildMime({
        to: ADDRESS,
        from: 'mailer-daemon@example.com',
        messageId: '<vacation-daemon@example.com>',
        text: 'Delivery failed',
      }),
    })
    await deliver({
      to: ADDRESS,
      from: 'spam@example.com',
      raw: buildMime({ to: ADDRESS, from: 'spam@example.com', messageId: '<vacation-blocked@example.com>', text: 'Buy now' }),
    })
    expect(await deliver({
      to: ADDRESS,
      from: ADDRESS,
      raw: buildMime({ to: ADDRESS, from: ADDRESS, messageId: '<vacation-self@example.com>', text: 'Loop' }),
    })).toBe('dropped')

    expect(send).not.toHaveBeenCalled()
  })

  it('releases the vacation claim when the provider fails so a retry can reply', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('provider down'))
      .mockResolvedValue({ messageId: 'vacation-reply@example.com' })
    env = testBindings(database.db, {
      EMAIL_MAILBOX: harness.namespace,
      FILES: r2,
      EMAIL: { send } as unknown as Env['EMAIL'],
    })
    await setSettings({ vacation: vacation() })

    expect(await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-retry-1@example.com>', text: 'Hi' }),
    })).toBe('created')
    expect(send).toHaveBeenCalledTimes(1)
    expect(inbox()).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('vacation auto-reply could not be sent'), expect.any(Error))
    const claimKey = `vacation:${ACCOUNT}:alice@example.com:always`
    expect(harness.store(ACCOUNT).claimInbound(claimKey, Date.now())).toBe(true)
    harness.store(ACCOUNT).releaseInbound(claimKey)

    expect(await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-retry-2@example.com>', text: 'Hi again' }),
    })).toBe('created')
    expect(send).toHaveBeenCalledTimes(2)

    await deliver({
      to: ADDRESS,
      from: 'alice@example.com',
      raw: buildMime({ to: ADDRESS, from: 'alice@example.com', messageId: '<vacation-retry-3@example.com>', text: 'Still there?' }),
    })
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('inline images from mainstream mail clients', () => {
  const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3CnwAAAABJRU5ErkJggg=='

  function relatedMime(input: {
    contentId: string
    html: string
    subject: string
    quotedPrintable?: boolean
    disposition?: string
  }): string {
    const html = input.quotedPrintable ? input.html.replace(/=/g, '=3D') : input.html
    return [
      'From: Alice <alice@example.com>',
      `To: ${ADDRESS}`,
      `Subject: ${input.subject}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="rel-1"',
      '',
      '--rel-1',
      'Content-Type: text/html; charset="utf-8"',
      `Content-Transfer-Encoding: ${input.quotedPrintable ? 'quoted-printable' : '7bit'}`,
      '',
      html,
      '--rel-1',
      'Content-Type: image/png; name="image.png"',
      `Content-Disposition: ${input.disposition ?? 'inline'}; filename="image.png"`,
      'Content-Transfer-Encoding: base64',
      `Content-ID: <${input.contentId}>`,
      '',
      PNG_1PX,
      '--rel-1--',
      '',
    ].join('\r\n')
  }

  async function deliverAndRead(subject: string, contentId: string, html: string, options: { quotedPrintable?: boolean, disposition?: string } = {}) {
    expect(await deliver({
      to: ADDRESS,
      raw: relatedMime({ subject, contentId, html, ...options }),
    })).toBe('created')
    const row = inbox().find((entry) => entry.subject === subject)
    expect(row).toBeDefined()
    const attachments = (await loadEmailAttachments(database.db, USER, [row!.id])).get(row!.id) ?? []
    return { row: row!, attachments }
  }

  it('keeps a Gmail content id and its inline part', async () => {
    const cid = 'ii_lz9x1abc@mail.gmail.com'
    const { row, attachments } = await deliverAndRead('Gmail inline', cid, `<div><img src="cid:${cid}" width="120"></div>`)
    expect(row.body).toContain(`src="cid:${cid}"`)
    expect(attachments).toHaveLength(1)
    expect(attachments[0]).toMatchObject({
      filename: 'image.png',
      mime: 'image/png',
      contentId: `<${cid}>`,
      disposition: 'inline',
    })
  })

  it('decodes the quoted-printable body Outlook sends', async () => {
    const cid = 'image001.png@01DA1234.56789ABC'
    const { row, attachments } = await deliverAndRead(
      'Outlook inline',
      cid,
      `<html><body><img src="cid:${cid}" alt="picture"></body></html>`,
      { quotedPrintable: true },
    )
    expect(row.body).toContain(`src="cid:${cid}"`)
    expect(attachments[0]).toMatchObject({ contentId: `<${cid}>`, disposition: 'inline' })
  })

  it('keeps an Apple Mail uuid and a QQ attachment-disposition image referenceable', async () => {
    const apple = 'B4C1D2E3-0000-4000-8000-ABCDEF012345'
    const first = await deliverAndRead('Apple inline', apple, `<img src="cid:${apple}">`)
    expect(first.row.body).toContain(`cid:${apple}`)
    expect(first.attachments[0]).toMatchObject({ contentId: `<${apple}>` })

    const qq = 'img001@qq.com'
    const second = await deliverAndRead('QQ inline', qq, '<img src="cid:img001%40qq.com">', { disposition: 'attachment' })
    expect(second.row.body).toContain('cid:img001%40qq.com')
    expect(second.attachments[0]).toMatchObject({
      filename: 'image.png',
      mime: 'image/png',
      contentId: `<${qq}>`,
      disposition: 'attachment',
    })
  })

  it('normalizes the image/jpg spelling some senders use', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    expect(safeAttachmentMime(jpeg, 'image/jpg')).toBe('image/jpeg')
    expect(safeAttachmentMime(jpeg, 'image/pjpeg')).toBe('image/jpeg')
    expect(safeAttachmentMime(jpeg, 'image/jpg; charset=binary')).toBe('image/jpeg')
  })
})

describe('the inbound parsing helpers', () => {
  it('normalizes an angle-bracket recipient to a bare lower-case address', () => {
    expect(normalizeEnvelopeAddress('Name <ME@Example.COM>')).toBe('me@example.com')
    expect(normalizeEnvelopeAddress('  me@example.com ')).toBe('me@example.com')
  })

  it('extracts message ids in wire order and ignores bare tokens', () => {
    expect(extractInboundMessageIds('<a@example.com> bare <b@example.com>')).toEqual([
      'a@example.com',
      'b@example.com',
    ])
    expect(extractInboundMessageIds(undefined)).toEqual([])
  })

  it('formats display names with commas, semicolons, quotes and non-ASCII text for replies', () => {
    expect(formatAddressList([
      { name: 'Doe, John', address: 'john@example.com' },
      { name: 'Semi; Colon', address: 'semi@example.com' },
      { name: 'He said "Hi" \\ ok', address: 'quote@example.com' },
      { name: '张三', address: 'zhang@example.com' },
    ])).toBe('"Doe, John" <john@example.com>, "Semi; Colon" <semi@example.com>, "He said \\"Hi\\" \\\\ ok" <quote@example.com>, 张三 <zhang@example.com>')
  })

  it('accepts a parseable past date and rejects a future one', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    expect(clampInboundDate('2025-01-01T00:00:00Z', now)).toBe(Date.parse('2025-01-01T00:00:00Z'))
    expect(clampInboundDate('2026-01-03T00:00:00Z', now)).toBe(now)
    expect(clampInboundDate(undefined, now)).toBe(now)
  })
})
