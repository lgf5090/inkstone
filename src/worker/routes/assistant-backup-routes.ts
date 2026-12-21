/** Backup, configuration transfer, activity, audit and session-import routes for the assistant API. */
import { Hono } from 'hono'
import { MAX_BACKUP_BYTES } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { exportAssistant, importAssistant } from '../assistant/backup'
import { exportAssistantConfig, importAssistantConfig } from '../assistant/config-transfer'
import { importSessionFile, MAX_SESSION_FILE_BYTES, SESSION_IMPORT_BODY_BYTES } from '../assistant/session-import'
import { formatBytes } from '@shared/byte-format'
import { store } from './assistant-route-support'
export const backupRoutes = new Hono<AppBindings>()
backupRoutes.get('/stats/overview', async (c) => c.json({ overview: await store(c).usageOverview() }))

backupRoutes.get('/activity', async (c) => c.json({ activity: await store(c).listActivity(100) }))

/** Security events are read apart from the capped activity feed, so a disclosure is never evicted. */
backupRoutes.get('/security-audit', async (c) =>
  c.json({ events: await store(c).listSecurityAudit(100) }))

// -------------------------------------------------------------- export/import

/**
 * The backup file, together with the size a restore can read.
 *
 * Export is unbounded and import is not: `MAX_BACKUP_BYTES` is what the import route accepts, so a big
 * account can write a file it cannot read back. The file is the reader's own data, so this still hands it
 * over — refusing would turn "too large to restore" into "no copy at all" — but it says the truth in every
 * channel a response has, because the worst time to meet that ceiling is the day the file is needed.
 * Nothing here truncates: the number reported is the number of bytes sent.
 */
backupRoutes.get('/export', async (c) => {
  const s = store(c)
  const payload = await exportAssistant(s)
  const text = JSON.stringify(payload, null, 2)
  const bytes = new TextEncoder().encode(text).byteLength
  const importable = bytes <= MAX_BACKUP_BYTES
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': 'attachment; filename="inkstone-assistant-backup.json"',
    'x-backup-bytes': String(bytes),
    'x-backup-importable': String(importable),
  })
  if (!importable) {
    headers.set('warning', `299 inkstone "This backup is ${formatBytes(bytes)}, over the ${formatBytes(MAX_BACKUP_BYTES)} a restore can read. Delete older conversations, answers or to-dos and export again."`)
  }
  await s.recordActivity('data.exported', importable
    ? 'assistant backup downloaded'
    : `assistant backup downloaded: ${formatBytes(bytes)}, over the ${formatBytes(MAX_BACKUP_BYTES)} a restore can read`)
  return new Response(text, { headers })
})

/**
 * Configuration without data: settings, providers, models, Skills and Agents.
 *
 * Provider keys are absent by construction, so this is the file a reader can move between accounts or
 * paste into a bug report without leaking the right to spend their balance. The restore says how many
 * rows it merged and how many it left alone because the account already had them.
 */
backupRoutes.get('/config/export', async (c) => {
  const payload = await exportAssistantConfig(store(c))
  const text = JSON.stringify(payload, null, 2)
  return new Response(text, {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="inkstone-assistant-config.json"',
    },
  })
})

backupRoutes.post('/config/import', async (c) => {
  const s = store(c)
  const raw = await readJson<Record<string, unknown>>(c, MAX_BACKUP_BYTES)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('The config is not a JSON object.')
  try {
    const imported = await importAssistantConfig(s, raw)
    await s.recordActivity('data.imported', `config imported (${imported.providers} provider(s), ${imported.projects} agent(s))`)
    return c.json({ imported })
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'That config could not be imported.')
  }
})

backupRoutes.post('/import', async (c) => {  const s = store(c)
  // A backup is a file the reader picked, so it is read under the same byte ceiling as the other
  // whole-store imports rather than handed to `req.json()` uncapped.
  let raw: Record<string, unknown>
  try {
    raw = await readJson<Record<string, unknown>>(c, MAX_BACKUP_BYTES)
  } catch (error) {
    // The body reader answers "too large" with no number and no way down. This file came from an export
    // that is deliberately unbounded, so the one thing the reader can still do is named here.
    if (error instanceof ApiError && error.status === 413) {
      throw ApiError.tooLarge(`That backup is over the ${formatBytes(MAX_BACKUP_BYTES)} a restore can read. Delete older conversations, answers or to-dos, export again, and import the new file.`)
    }
    throw error
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('The backup is not a JSON object.')
  const summary = await importAssistant(s, raw as Record<string, unknown>)
  await s.recordActivity('data.imported', `backup imported (${summary.conversations} conversation(s))`)
  return c.json({ imported: summary })
})

/**
 * A chat log exported somewhere else, read in as threads of this account.
 *
 * Not the backup route: this file was not written by this app, so there is no format marker to check and
 * no promise that its rows are rows. What is promised instead is in `session-import.ts` — the shapes a
 * reader is likely to have are read, the turns that cannot be stored are refused out loud, and the counts
 * in the answer are the counts the batches wrote. The text arrives as a JSON field rather than as a file
 * body because that is the shape the backup import on the same screen already posts; the ceiling is on the
 * text either way, and the ceiling that counts is the one applied here rather than the one the browser
 * checked before asking.
 */
backupRoutes.post('/sessions/import', async (c) => {
  const s = store(c)
  let raw: { filename?: unknown, text?: unknown }
  try {
    raw = await readJson<{ filename?: unknown, text?: unknown }>(c, SESSION_IMPORT_BODY_BYTES)
  } catch (error) {
    // The body reader gives no number and no way down, and the reader has to know which file to go split.
    if (error instanceof ApiError && error.status === 413) {
      throw ApiError.tooLarge(`That file is over the ${formatBytes(MAX_SESSION_FILE_BYTES)} a session import reads. Split it into fewer conversations and import them one at a time.`)
    }
    throw error
  }
  if (typeof raw.text !== 'string' || !raw.text.trim()) throw ApiError.badRequest('No file text arrived.')
  // The name only steers which shape is tried first; the content decides, so a lying extension costs the
  // reader a retry rather than a wrong import.
  const filename = typeof raw.filename === 'string' ? raw.filename.slice(0, 300) : ''
  const summary = await importSessionFile(s, filename, raw.text)
  await s.recordActivity('session.imported', `session file imported (${summary.threads} thread(s), ${summary.messages} message(s))`)
  return c.json({ imported: summary })
})
