/** Chat attachment file routes for the assistant API. */
import { Hono } from 'hono'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { FORM_BODY_LIMITS, JSON_BODY_LIMITS, readFormDataWithinLimit, readJson } from '../lib/request'
import { readBoundedBytes } from '../lib/body-stream'
import { isInlineSafe } from '../lib/image'
import { CHAT_IMAGE_MAX_BYTES, ChatUploadError, deleteChatObject, readChatObject, saveChatUpload } from '../assistant/chat-files'
import { NO_REDIRECT, isRedirectResponse } from '../lib/no-redirect'
import { formatBytes } from '@shared/byte-format'
import { requiredId, store } from './assistant-route-support'
export const fileRoutes = new Hono<AppBindings>()
export const ATTACHMENT_URL_TIMEOUT_MS = 15_000

// ----------------------------------------------------------- chat attachments

/** The reader's own uploads, newest first; the composer's picker walks this. */
fileRoutes.get('/files', async (c) => c.json({ files: await store(c).listChatAttachments() }))

fileRoutes.post('/files', async (c) => {
  const s = store(c)
  const form = await readFormDataWithinLimit(c.req, FORM_BODY_LIMITS.attachment)
  const file = form.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('Missing file field.')
  // The browser's own reading of the document, when it could make one. Absent is fine: the file is
  // still stored and named, and the model is told the contents were not read.
  const extractedText = form.get('text')
  try {
    const attachment = await saveChatUpload(s, c.env, {
      bytes: new Uint8Array(await file.arrayBuffer()),
      mime: file.type,
      filename: file.name,
      ...(typeof extractedText === 'string' && extractedText ? { extractedText } : {}),
    })
    return c.json({ attachment }, 201)
  } catch (error) {
    if (error instanceof ChatUploadError) {
      if (error.kind === 'quota') throw new ApiError(429, 'too_many_attempts', error.message)
      throw ApiError.badRequest(error.message)
    }
    throw error
  }
})

/**
 * Pulls a remote file in so the assistant can read it rather than being told a URL it cannot open.
 *
 * The endpoint guard is the one the AI proxy uses: https only, no credentials, no link-local target.
 * A chat message can name any URL the reader types, and this route fetches with the deployment's own
 * network position, so an unchecked URL is a request forgery with a friendly face.
 */
fileRoutes.post('/files/url', async (c) => {
  const s = store(c)
  const body = await readJson<{ url?: unknown }>(c, JSON_BODY_LIMITS.small)
  const raw = typeof body.url === 'string' ? body.url.trim() : ''
  let target: URL
  try {
    target = assertRelayableEndpoint(raw)
  } catch {
    throw ApiError.badRequest('Only a public http(s) URL can be fetched.')
  }
  if (target.protocol !== 'https:') throw ApiError.badRequest('Only an https URL can be fetched.')
  const controller = new AbortController()
  const deadline = Date.now() + ATTACHMENT_URL_TIMEOUT_MS
  const timer = setTimeout(() => controller.abort(), ATTACHMENT_URL_TIMEOUT_MS)
  let bytes: Uint8Array
  let mime = ''
  try {
    const response = await fetch(target.toString(), {
      redirect: NO_REDIRECT,
      headers: { 'user-agent': 'Inkstone-Chat/1.0' },
      signal: controller.signal,
    })
    if (isRedirectResponse(response)) throw ApiError.badRequest('That URL redirects, which fetches refuse.')
    if (!response.ok) throw ApiError.badRequest(`That URL returned ${response.status}.`)
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > CHAT_IMAGE_MAX_BYTES) throw ApiError.badRequest(`That file is ${formatBytes(declared)}, above the limit.`)
    bytes = await readBoundedBytes(response.body, {
      maxBytes: CHAT_IMAGE_MAX_BYTES,
      deadline,
      tooLarge: () => ApiError.badRequest(`That file is larger than ${formatBytes(CHAT_IMAGE_MAX_BYTES)}.`),
    })
    mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim()
  } catch (error) {
    if (error instanceof ApiError) throw error
    const timedOut = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
    throw ApiError.badRequest(timedOut ? 'That URL took too long to download.' : 'That URL could not be reached.')
  } finally {
    clearTimeout(timer)
  }
  const named = decodeURIComponent(target.pathname.split('/').pop() ?? '').slice(0, 160)
  try {
    const attachment = await saveChatUpload(s, c.env, { bytes, mime, filename: named || 'remote-file' })
    return c.json({ attachment }, 201)
  } catch (error) {
    if (error instanceof ChatUploadError) {
      if (error.kind === 'quota') throw new ApiError(429, 'too_many_attempts', error.message)
      throw ApiError.badRequest(error.message)
    }
    throw error
  }
})

fileRoutes.get('/files/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const [row] = await s.chatAttachments([id])
  if (!row) throw ApiError.notFound('Attachment not found')
  const bytes = await readChatObject(c.env, row.key)
  if (!bytes) throw ApiError.notFound('The stored file is no longer there.')
  // The mime on the row is whatever the browser claimed, so it cannot be a rendering promise: a file
  // uploaded as `text/html` would otherwise run against this origin the moment someone opened its
  // address. Only pictures are shown inline — the same rule the notebook's own file route applies, and
  // the reason an `<img>` for a picture or a thumbnail still works while a document downloads instead.
  const inline = c.req.query('download') !== '1' && isInlineSafe(row.mime)
  return new Response(bytes as unknown as BodyInit, {
    headers: {
      'content-type': row.mime || 'application/octet-stream',
      'content-length': String(bytes.byteLength),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    },
  })
})

/**
 * The composer's X button: an upload nobody sent is an upload that should stop existing.
 *
 * The count is part of the answer because the file is not always standalone. Turns keep their own record of
 * what was attached to them, so a delete that found references rewrote those rows, and a caller that said
 * only "deleted" would be describing something else — a file that had been part of the conversation.
 */
fileRoutes.delete('/files/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const { removed, strippedTurns } = await s.deleteChatAttachment(id)
  // Safe to take the bytes only now: the references and the row went together, so nothing this account owns
  // can still name this object.
  if (removed) await deleteChatObject(c.env, removed.key)
  return c.json({ deleted: Boolean(removed), referenced_by_turns: strippedTurns })
})
