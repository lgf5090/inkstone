
import { CLIENT_HEADER } from '@shared/constants'
import { truncateText } from '@shared/text-utils'
import type { ChatAttachment } from '@shared/assistant'
import type { CurrencyCode, NotifyLocale } from '@shared/subscriptions/model'
import type { PublicSharePresence } from '@shared/share-presence'
import type { BlogSettings } from '@shared/blog/settings'
import type { AssistantLogQuery } from '@shared/assistant'
import type { TaskList } from '@shared/todos/model'
import { REMIND_OFFSET_MS, type RemindTier } from '@shared/todos/model'
import type { EmailScheduledSend } from '@shared/email/model'
import { publishBroadcast } from './db'
import { randomLocalId } from './random-id'
import { getLocale, t, translateApiError, translateAssistantMessage } from './i18n'


export const CLIENT_ID = randomLocalId()

export const BLOG_SETTINGS_CACHE_MS = 5_000
export const blogSettingsState: {
  cache: { data: BlogSettings; expiresAt: number } | null
  inflight: Promise<BlogSettings> | null
  epoch: number
} = { cache: null, inflight: null, epoch: 0 }

export function clearBlogSettingsCache(): void {
  blogSettingsState.epoch++
  blogSettingsState.cache = null
  blogSettingsState.inflight = null
}

/**
 * A list as the organizer page reads it: the shared shape plus where it sits.
 *
 * `archivedAt` is the moment the reader put the list away, or null while it is in use; `parentId` is
 * the one container it sits under, or null at the top level. Kept beside the API client rather than
 * in the shared model because they are fields of this screen's answer, not facts every task surface
 * reads.
 */
export type TaskListEntry = TaskList & {
  archivedAt: number | null
  parentId: string | null
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /**
     * What the route actually said, kept next to the localised line rather than in place of it.
     *
     * A code the client has a mapping for answers with one sentence for every kind of mistake it covers —
     * "the request is invalid" covers an unset name and an over-long one alike — while the route usually
     * names the field it refused, and says what is wrong with it. Mapping the code used to throw that
     * sentence away, so a form could only repeat the generic refusal for a mistake it was able to point at.
     * This line carries both: the route's message, and its `details` rendered as `field: reason` pairs.
     *
     * It is a detail line for a surface that has one, never a toast headline: it is the server's own
     * English, and no catalog key translates it. Everything in it is text the deployment wrote rather than
     * the app, so it arrives already flattened to one bounded plain line with credential-shaped runs taken
     * out — a surface prints it as a child node, and nothing here builds markup.
     */
    readonly serverMessage?: string,
    readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }

  get isOffline(): boolean {
    return this.status === 0
  }
  get isAuth(): boolean {
    return this.status === 401
  }
  get isConflict(): boolean {
    return this.status === 409
  }
}

/** How much of the route's own reason a surface is shown. */
export const SERVER_REASON_MAX_CHARS = 240
/** A field's reason is a phrase, not a document; a validator's whole error tree is not one line. */
export const SERVER_DETAIL_MAX_VALUE_CHARS = 90
export const SERVER_DETAIL_MAX_PAIRS = 6
export const SERVER_DETAIL_MAX_DEPTH = 2

/**
 * Runs that carry a credential's shape rather than a reason's.
 *
 * A route can echo back what it refused — an API key being validated, a header a remote server sent — and
 * this line is written to sit on a screen a screenshot can leave. Refusing to show a secret is not the
 * same as hiding the mistake: the label in front of it stays, so the reader still sees which field the
 * route was talking about.
 */
export const CREDENTIAL_PLACEHOLDER = '[redacted]'
export const CREDENTIAL_SHAPED: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${CREDENTIAL_PLACEHOLDER}`],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, `sk-${CREDENTIAL_PLACEHOLDER}`],
  [/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret)["']?\s*[:=]\s*)[^\s"',;]{6,}/gi, `$1${CREDENTIAL_PLACEHOLDER}`],
  // A bare opaque run: a key the route printed without naming it.
  [/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, CREDENTIAL_PLACEHOLDER],
]

/**
 * The field-level half of a refusal, as `field.path: what is wrong with it`.
 *
 * Covers the two shapes the routes actually answer with: a flat `{ field: 'reason' }` (or a list of
 * reasons under one field), and a validator's `{ fieldErrors: { field: […] } }` one level deeper. Past
 * that depth the payload is a document rather than an explanation, so it is left out instead of being
 * stringified — an `[object Object]` on a failure line teaches the reader nothing about the field.
 */
export function detailPairs(details: unknown): string[] {
  const out: string[] = []
  walk(details, '', 0)
  return out

  function walk(value: unknown, path: string, depth: number): void {
    if (value === null || value === undefined || depth > SERVER_DETAIL_MAX_DEPTH) return
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      const text = truncateText(String(value), SERVER_DETAIL_MAX_VALUE_CHARS)
      if (text) out.push(path ? `${path}: ${text}` : text)
      return
    }
    if (Array.isArray(value)) {
      const scalars = value.filter((entry) => typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean')
      if (path && scalars.length === value.length && scalars.length) {
        out.push(`${path}: ${truncateText(scalars.map(String).join('; '), SERVER_DETAIL_MAX_VALUE_CHARS)}`)
        return
      }
      for (const entry of value.slice(0, SERVER_DETAIL_MAX_PAIRS)) walk(entry, path, depth + 1)
      return
    }
    if (typeof value !== 'object') return
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, SERVER_DETAIL_MAX_PAIRS)) {
      walk(entry, path ? `${path}.${key}` : key, depth + 1)
    }
  }
}

/**
 * The route's own reason as one line the interface may print, or nothing when it said nothing.
 *
 * Built in the one place a route's answer becomes an error, so every surface that already shows this line
 * — the settings forms' inline refusal, a toast's description — gains the field names without any caller
 * having to reassemble them. Control characters and line breaks go because the line sits inside a
 * sentence; credentials go because a refusal never needs the value it refused to be readable again.
 */
export function serverReason(message: string | undefined, details: unknown, translate: (text: string) => string = (text) => text): string | undefined {
  const flat = [message?.trim(), ...detailPairs(details).map(translate)]
    .filter((part): part is string => Boolean(part))
    .join(' — ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return undefined
  const safe = CREDENTIAL_SHAPED.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), flat)
  return truncateText(safe, SERVER_REASON_MAX_CHARS)
}

/** The `{ error: { code, message, details } }` half of a route's failure answer. */
export interface RouteErrorBody {
  code?: string
  message?: string
  details?: unknown
}

/**
 * The refusal a route answered with, told the way the interface reads it.
 *
 * The headline is the app's own sentence for that code, in the reader's language; the second line is what
 * the route said about the field it refused. One factory for both, because the download path used to build
 * the same error and keep only the code — which is how a too-large archive read as a mystery.
 *
 * Exported for the one caller that cannot reach it through `request()`: the assistant's streamed turn owns
 * its response because on success it is not a body but a `ReadableStream`, so it reads its own failure — and
 * it must not assemble that second line again. What makes the line safe to print is a policy, not a format:
 * how much of it a screen may hold, which control characters may sit inside a sentence, which runs are a
 * credential rather than a diagnosis. Restated in a second place, that policy is free to drift from the one
 * the review set, and the drift shows up as a leak or a truncated reason rather than as a failing test. So
 * the streamed turn calls this, and `stream-refusal.test.ts` pins its output against the JSON path's for the
 * same body, which is the only way the rule stays one rule.
 */
export function acceptedPermissionReason(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return undefined
  const accepted = (details as { acceptedPermissions?: unknown }).acceptedPermissions
  if (!Array.isArray(accepted)) return undefined
  const labels = accepted.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const permission = (entry as { permission?: unknown }).permission
    const level = (entry as { level?: unknown }).level
    return typeof permission === 'string' && typeof level === 'string'
      ? [t('development.github.errors.required_permission', { permission: permission.slice(0, 100), level: level.slice(0, 40) })]
      : []
  })
  return labels.length > 0 ? labels.join('; ') : undefined
}

export function routeApiError(status: number, body: unknown, retryAfterMs?: number, assistant = false): ApiError {
  const error = (body as { error?: RouteErrorBody } | null | undefined)?.error
  const code = error?.code ?? 'unknown'
  const fallback = error?.message ?? t('api.request_failed_status', { status })
  const reason = typeof body === 'string' ? body : error?.message
  const routeReason = assistant ? translateAssistantMessage(reason, true) : reason
  const permissionReason = code === 'github_forbidden' ? acceptedPermissionReason(error?.details) : undefined
  return new ApiError(
    status,
    code,
    translateApiError(code, fallback),
    error?.details,
    permissionReason
      ? serverReason(permissionReason, undefined)
      : serverReason(routeReason || undefined, error?.details, assistant ? (text) => translateAssistantMessage(text, true) : undefined),
    retryAfterMs,
  )
}

export function retryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('Retry-After')
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(raw)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

/** How much of a file's name a refusal line may hold; the chip beside it already carries the whole name. */
export const TRANSFER_NAME_MAX_CHARS = 60

/**
 * The refusal of a bulk transfer, told with the file it was about.
 *
 * The upload and the download own their transport — a progress bar needs byte counts that `fetch` never
 * reports — so neither can throw from inside `request()`. They used to invent the whole sentence: the route's
 * `message` as the headline, or a bare status code when it had none. That lost twice. A composer holding four
 * attachments and one refusal could not say which chip to pull, and the route's own words reached the screen
 * unbounded, unflattened and with any credential it echoed still in them, because the policy that keeps those
 * out lives in the factory.
 *
 * So the headline stays the transfer's own line, naming which direction and which status, and the reason rides
 * beside it as the detail every other surface already prints. The detail comes out of `routeApiError()` rather
 * than being assembled again here: how much of a route's sentence a screen may hold is one policy, and a
 * second place to state it is a second place it can drift.
 */
export function transferApiError(status: number, body: unknown, headline: string): ApiError {
  const failure = routeApiError(status, body)
  return new ApiError(status, failure.code, headline, failure.details, failure.serverMessage)
}

export interface RequestOptions {
  method?: string
  body?: unknown
  signal?: AbortSignal
  formData?: FormData
  timeoutMs?: number
  /** Let the browser finish a small write after the document goes away. */
  keepalive?: boolean
  /**
   * Conditional GET/POST support for a caller that polls. `onEtag` is handed whatever the server
   * answered with, including on the 304 that carries no body, so the next beat can send it back.
   */
  ifNoneMatch?: string
  /**
   * A conditional write's precondition: the revision the caller read. Sent as `If-Match`, which the
   * task routes compare with the row's own revision before they write.
   */
  ifMatch?: string
  /**
   * The key that makes a retried create one create. Sent as `Idempotency-Key`, which the task route
   * answers through the same operation table every MCP write already uses: a create the server landed
   * but whose response was lost is answered with the row it wrote, not with a second one.
   */
  idempotencyKey?: string
  onEtag?: (etag: string | null) => void
  /** A question about *now* must not be answered from the cache; a stored "where is the talk" is a
   * different question's answer. */
  cache?: RequestCache
}

/** What a channel fan-out cost, as the worker reports it after one message. */
export interface DispatchSummary {
  attempted: number
  successCount: number
  failedCount: number
}

/** The fields of a payment a reader may correct; the period is the receipt's, not theirs to edit. */
export interface PaymentPatch {
  date?: string
  amount?: number
  currency?: CurrencyCode
  note?: string
}

/** The settings a save may carry. Anything left out keeps what the account already had. */
export interface SettingsPatch {
  timezone?: string
  notificationHours?: string[]
  showLunar?: boolean
  paymentHistoryLimit?: number
  locale?: NotifyLocale
  baseCurrency?: CurrencyCode
  budgetMonthly?: number | null
  budgetYearly?: number | null
  budgetCategories?: Record<string, number>
  rateOverrides?: Record<string, number>
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal, formData, timeoutMs, keepalive, ifNoneMatch, ifMatch, idempotencyKey, onEtag, cache } = options

  const headers: Record<string, string> = {
    [CLIENT_HEADER]: '1',
    'X-Inkstone-Origin': CLIENT_ID,
    'Accept-Language': getLocale(),
  }
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch
  if (ifMatch) headers['If-Match'] = ifMatch
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  let payload: BodyInit | undefined
  if (formData) {
    payload = formData
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }

  const timeoutController = timeoutMs && timeoutMs > 0 ? new AbortController() : null
  let timedOut = false
  let timeoutHandle = 0
  let detachCallerSignal: (() => void) | undefined
  if (timeoutController) {
    const abortFromCaller = () => timeoutController.abort(signal?.reason)
    if (signal?.aborted) abortFromCaller()
    else if (signal) {
      signal.addEventListener('abort', abortFromCaller, { once: true })
      detachCallerSignal = () => signal.removeEventListener('abort', abortFromCaller)
    }
    timeoutHandle = window.setTimeout(() => {
      timedOut = true
      timeoutController.abort()
    }, timeoutMs)
  }

  try {
    const response = await fetch(path, {
      method,
      headers,
      body: payload,
      signal: timeoutController?.signal ?? signal,
      credentials: 'same-origin',
      ...(keepalive ? { keepalive: true } : {}),
      ...(cache ? { cache } : {}),
    })

    const notifyOtherTabs = method !== 'GET' && shouldNotifyOtherTabs(path)
    if (response.status === 204) {
      if (notifyOtherTabs) publishBroadcast({ type: 'local-write', clientId: CLIENT_ID })
      return undefined as T
    }

    // A 304 is not `ok` to fetch, so it has to be answered before the failure path below or every
    // "nothing moved" beat would surface as an error. It carries no body: the caller keeps what it
    // holds, and the ETag it already has is the one that just proved itself.
    if (response.status === 304) {
      onEtag?.(response.headers.get('ETag') ?? ifNoneMatch ?? null)
      return undefined as T
    }

    const isJson = isJsonResponse(response)
    let data: unknown = null
    let invalidJson = false
    if (isJson) {
      const raw = await response.text()
      if (raw.trim()) {
        try {
          data = JSON.parse(raw)
        } catch {
          invalidJson = true
        }
      }
    } else if (!response.ok) {
      data = await response.text()
    }

    if (!response.ok) throw routeApiError(response.status, data, retryAfterMs(response.headers), path.startsWith('/api/assistant'))

    if (invalidJson) {
      throw new ApiError(502, 'invalid_response', t("api.invalid_server_response"))
    }

    if (notifyOtherTabs) {
      publishBroadcast({ type: 'local-write', clientId: CLIENT_ID })
    }
    return (isJson ? data : await response.text()) as T
  } catch (err) {
    if (err instanceof ApiError) throw err
    if (timedOut) throw new ApiError(0, 'request_timeout', t("api.request_timed_out"))
    if ((err as Error)?.name === 'AbortError') throw err
    throw new ApiError(0, 'offline', t("api.no_network_connection"))
  } finally {
    if (timeoutHandle) window.clearTimeout(timeoutHandle)
    detachCallerSignal?.()
  }
}

export function isJsonResponse(response: Response): boolean {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  return mediaType === 'application/json' || Boolean(mediaType?.endsWith('+json'))
}

export async function fetchDownload(path: string, fallbackName: string): Promise<{ response: Response; filename: string }> {
  let response: Response
  try {
    response = await fetch(path, {
      headers: {
        [CLIENT_HEADER]: '1',
        'X-Inkstone-Origin': CLIENT_ID,
        'Accept-Language': getLocale(),
      },
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'offline', t("api.no_network_connection"))
  }

  if (!response.ok) {
    const data = isJsonResponse(response)
      ? await response.json().catch(() => null)
      : null
    throw routeApiError(response.status, data, undefined, path.startsWith('/api/assistant'))
  }

  const disposition = response.headers.get('Content-Disposition') ?? ''
  const filename = /filename="([^"\r\n]+)"/i.exec(disposition)?.[1] ?? fallbackName
  return { response, filename }
}

export async function saveDownload(format: 'json' | 'zip'): Promise<void> {
  if (format === 'zip') {
    const picker = (window as Window & {
      showSaveFilePicker?: (options: {
        suggestedName: string
        types: Array<{ description: string; accept: Record<string, string[]> }>
      }) => Promise<FileSystemFileHandle>
    }).showSaveFilePicker
    if (picker) {
      let handle: FileSystemFileHandle
      try {
        handle = await picker.call(window, {
          suggestedName: `inkstone-backup-${new Date().toISOString().replace(/[-:TZ]/g, '').slice(0, 15)}.zip`,
          types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
        })
      } catch (error) {
        if ((error as Error)?.name === 'AbortError') return
        throw error
      }
      const { response } = await fetchDownload('/api/export?format=zip', 'inkstone-backup.zip')
      if (!response.body) throw new ApiError(0, 'unknown', t('api.no_network_connection'))
      const writable = await handle.createWritable()
      await response.body.pipeTo(writable)
      return
    }

    const { response, filename } = await fetchDownload('/api/export?format=zip', 'inkstone-backup.zip')
    await saveResponseDownload(response, filename)
    return
  }

  const { response, filename } = await fetchDownload('/api/export?format=json', 'inkstone-export.json')
  await saveResponseDownload(response, filename)
}

export async function saveResponseDownload(response: Response, filename: string): Promise<void> {
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

export function shouldNotifyOtherTabs(path: string): boolean {
  return /^\/api\/(?:notes(?:\/|$)|folders(?:\/|$)|tags(?:\/|$)|import(?:\?|$))/.test(path)
}


/** What the owner's own question answers: nothing, or where the show is and how long it may run — and in
 * either case how many browsers have been reading it lately (PR-M7). */
export type PresenceStatus = { running: false, viewers: number } | { running: true, expiresAt: number, presence: PublicSharePresence, viewers: number }

/**
 * One calendar subscription as its owner's settings screen reads it.
 *
 * The worker's public reader (`routes/todo-feeds.ts`) owns the document; this is the management half:
 * the untrusted slug, the address built from it, whether a passcode stands in front of it, and the two
 * timestamps. A passcode hash has no field here and never travels — `hasPassword` is the whole marker.
 *
 * `url` is the route's answer for convenience, but the screen rebuilds the address from its own
 * `window.location.origin`: behind a proxy the origin the worker saw is not necessarily the one the
 * reader can reach, and a copied subscription has to be reachable from their calendar.
 */
export interface TodoFeedInfo {
  slug: string
  url: string
  hasPassword: boolean
  expiresAt: number | null
  /** Whether the server already reads this feed as expired, so the list marks it without a clock guess. */
  expired?: boolean
  createdAt: number
}

/**
 * Uploads one chat attachment with a byte counter.
 *
 * `XMLHttpRequest` rather than `request()`: fetch reports nothing while the body is going out, and a
 * multi-megabyte picture that appears to do nothing for ten seconds reads as a broken button.
 */
export function uploadChatFileWithProgress(
  file: File,
  onProgress: (sent: number, total: number) => void,
  extractedText?: string,
  signal?: AbortSignal,
): Promise<ChatAttachment> {
  return new Promise((resolve, reject) => {
    const form = new FormData()
    form.append('file', file)
    // The browser's own reading of a document, when it could make one; the server stores it beside the
    // bytes so the model is shown the contents on every turn rather than only the one that uploaded it.
    if (extractedText) form.append('text', extractedText)
    const xhr = new XMLHttpRequest()
    const cleanup = () => signal?.removeEventListener('abort', abort)
    const abort = () => xhr.abort()
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    xhr.open('POST', '/api/assistant/files')
    xhr.responseType = 'text'
    xhr.setRequestHeader(CLIENT_HEADER, '1')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total)
    }
    xhr.onload = () => {
      cleanup()
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText || 'null') as unknown
      } catch {
        // A gateway's HTML page, a truncated write: the status is all the answer says, so the headline the
        // transfer owns stays the whole story rather than quoting markup back at the reader.
        body = null
      }
      const attachment = (body as { attachment?: ChatAttachment } | null)?.attachment
      if (xhr.status >= 200 && xhr.status < 300 && attachment) {
        onProgress(file.size, file.size)
        resolve(attachment)
        return
      }
      reject(transferApiError(
        xhr.status,
        body,
        `Upload failed (${xhr.status}): ${truncateText(file.name, TRANSFER_NAME_MAX_CHARS)}`,
      ))
    }
    xhr.onerror = () => { cleanup(); reject(new Error('The upload could not reach the server.')) }
    xhr.onabort = () => { cleanup(); reject(new Error('The upload was cancelled.')) }
    xhr.send(form)
  })
}

/** Reads a stored file back with a byte counter, for the viewer's progress bar. */
export async function downloadChatFileWithProgress(
  id: string,
  onProgress: (received: number, total: number) => void,
): Promise<Blob> {
  const response = await fetch(`/api/assistant/files/${id}`, { headers: { [CLIENT_HEADER]: '1' } })
  if (!response.ok) {
    const data = isJsonResponse(response)
      ? await response.json().catch(() => null)
      : null
    throw transferApiError(response.status, data, `Download failed (${response.status})`)
  }
  const total = Number(response.headers.get('content-length') ?? 0)
  if (!response.body || !total) {
    const blob = await response.blob()
    onProgress(blob.size, blob.size)
    return blob
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.byteLength
    onProgress(received, total)
  }
  const merged = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new Blob([merged as unknown as BlobPart], { type: response.headers.get('content-type') ?? 'application/octet-stream' })
}

/**
 * What one session import did, as the route answered it.
 *
 * `src/worker/assistant/session-import.ts` owns this shape and the worker module is not something the
 * display layer may reach into, so the fields are restated here rather than imported. What keeps the two
 * agreeing is `tests/assistant-session-import.test.ts`, which reads the route's own answer and asserts
 * every one of these numbers against the tables.
 */
export interface SessionImportSummary {
  threads: number
  messages: number
  alreadyImported: number
  skipped: string[]
}

/**
 * Whether this deployment can push at all, and what a browser needs in order to subscribe.
 *
 * `src/worker/assistant/push.ts` owns this shape (`pushConfigStatus`) and the display layer may not reach
 * into a worker module, so it is restated here the way `SessionImportSummary` is. `reason` is the server's
 * own sentence about which variable is missing, which is why `enabled: false` is never a bare no — and why a
 * screen that hides its switch has something to say in its place.
 */
export interface PushConfig {
  enabled: boolean
  publicKey: string | null
  reason?: string
}

/**
 * One device as the account's own list describes it: the push service's origin and a digest, never the
 * credential or any piece of its path.
 *
 * The tail of an endpoint is the ability to place a notification on that machine, and this answer travels
 * through browser logs, screenshots and the clipboard, so the route hands back `<origin>#<digest>`. The
 * digest is one-way and path-independent on purpose: on a short-path service the whole token *is* the first
 * path segment, so no prefix of the endpoint may be echoed. Which of these rows is the reader's own device is
 * answered by `id` — the row id the subscription write returned — and never by comparing endpoint text.
 */
export interface PushSubscriptionRow {
  id: string
  endpoint: string
  createdAt: number
  failures: number
  lastError: string | null
}

/** The triple the browser produced, in the spelling the subscription route validates. */
export interface PushSubscriptionPayload {
  endpoint: string
  keys: { p256dh: string, auth: string }
}

/**
 * Reads the quick-add offset into the absolute reminder list the route accepts.
 *
 * The inline quick-add still speaks "15 minutes before" because that is what a person types, and the
 * editor speaks absolute instants because that is what a reminder is. The conversion happens here,
 * at the network boundary, so the offset never reaches the worker — the route has one shape to
 * validate and the stored row has one meaning. An explicit `reminders` list wins over the offset; a
 * body carrying neither is sent untouched.
 */
export function withReminderList(body: Record<string, unknown>): Record<string, unknown> {
  if (!('remind' in body)) return body
  const { remind, ...rest } = body
  if (Array.isArray(rest.reminders)) return rest
  const dueAt = rest.dueAt
  if (typeof dueAt !== 'number' || typeof remind !== 'string') return rest
  if (remind === 'none') return { ...rest, reminders: [] }
  const delay = REMIND_OFFSET_MS[remind as RemindTier]
  if (delay === undefined) return rest
  return { ...rest, reminders: [dueAt - delay] }
}

/** The log screen's filters, plus the two legacy names the insights drawer still uses. */
export type LogQuery = AssistantLogQuery & { before?: number, limit?: number }

export function logQueryParams(query: LogQuery): URLSearchParams {
  const params = new URLSearchParams()
  const values: Array<[string, string | number | boolean | undefined]> = [
    ['q', query.q], ['providerId', query.providerId], ['keyId', query.keyId], ['model', query.model],
    ['operation', query.operation], ['errorKind', query.errorKind], ['status', query.status],
    ['starred', query.starred], ['from', query.from], ['to', query.to], ['sinceMs', query.sinceMs],
    ['before', query.before], ['minLatencyMs', query.minLatencyMs], ['minInputTokens', query.minInputTokens],
    ['page', query.page], ['pageSize', query.pageSize], ['limit', query.limit], ['order', query.order],
    ['sortBy', query.sortBy], ['sortDir', query.sortDir],
  ]
  for (const [key, value] of values) {
    if (value !== undefined && value !== '' && value !== false) params.set(key, String(value))
  }
  return params
}

export interface EmailScheduledSendPage {
  items: EmailScheduledSend[]
  nextCursor: string | null
}
/** How many rows one import request writes; the route's own default, named here so the loop is explicit. */
export const TODO_CSV_IMPORT_SLICE = 50

/** One slice of a CSV import, as the route answers it. */
export interface TodoCsvImportSlice {
  created: number
  updated: number
  skipped: number
  invalid: number
  missingLists: number
  total: number
  errors: { line: number, reason: string }[]
  /** Where the next slice starts, or null when this one finished the file. */
  nextOffset: number | null
}

/** What a whole CSV import cost, added up over its slices. */
export type TodoCsvImportResult = Omit<TodoCsvImportSlice, 'nextOffset'>

export interface TodoJsonImportResult {
  total: number
  created: number
  skipped: number
  failed: number
  partial: boolean
  imported: Array<{ row: number, sourceId: string, taskId: string }>
  errors: Array<{ row: number, sourceId: string | null, reason: string, taskId?: string }>
  warnings: Array<{ row: number, sourceId: string, reason: string }>
}

/** How many task rows one JSON import request writes; the route's own default, named here so the loop is explicit. */
export const TODO_JSON_IMPORT_SLICE = 50

/** One slice of a JSON import, as the route answers it. */
export interface TodoJsonImportSlice extends TodoJsonImportResult {
  /** Where the next slice starts, or null when this one finished the document. */
  nextOffset: number | null
  /** Every source id handled so far mapped to the task it became (null when the row failed); echoed back on the next slice. */
  resolved: Record<string, string | null>
}


/**
 * Which turns a share link covers, as the query the worker reads it back from.
 *
 * Nothing at all for the whole thread, so the everyday link's request is the one it has always been and a
 * reader who never narrows anything sees no difference in the wire.
 */
export function shareScopeQuery(messageIds: readonly string[]): string {
  return messageIds.length ? `?messageIds=${messageIds.map(encodeURIComponent).join(',')}` : ''
}

export function toQuery(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '')
  if (!entries.length) return ''
  return `?${entries.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')}`
}

