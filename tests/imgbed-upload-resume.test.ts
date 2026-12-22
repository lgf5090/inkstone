// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelImgbedUpload, findImgbedUploadSession, imgbedApi, imgbedUpload, ImgbedUploadError, listImgbedUploadSessions } from '../src/client/features/imgbed/api'

class MemoryStorage {
  private values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
  clear() { this.values.clear() }
}

interface Call { method: string; url: string; body?: BodyInit | null }

const storage = new MemoryStorage()
const calls: Call[] = []
const parts = new Set<number>()
let failPart: number | null = null
let failNetwork = false
let completeStatus = 200
let statusParts: number[] = []
let sessionStatus = 200
let holdParts = false
let initCount = 0
let pendingXhr: Array<{ abort: () => void }> = []

class MockXhr {
  method = ''
  url = ''
  body?: BodyInit | null
  status = 200
  response: unknown = null
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {}
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  private headers = new Headers()
  private aborted = false
  open(method: string, url: string) { this.method = method; this.url = url }
  setRequestHeader() {}
  getResponseHeader(name: string) { return this.headers.get(name) }
  send(body?: BodyInit | null) {
    this.body = body
    const index = Number(new URL(this.url, 'https://test').pathname.split('/').at(-1))
    calls.push({ method: this.method, url: this.url, body })
    pendingXhr.push(this)
    if (holdParts) return
    queueMicrotask(() => {
      if (this.aborted) return
      if (failNetwork && index === failPart) { this.onerror?.(); return }
      if (index === failPart) {
        this.status = 503
        this.headers.set('Retry-After', '2')
        this.response = { error: { code: 'unavailable', message: 'Temporary failure' } }
      } else {
        parts.add(index)
        this.response = { ok: true }
      }
      this.onload?.()
    })
  }
  abort() { this.aborted = true; this.onabort?.() }
}

function json(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const file = () => {
  const value = new File(['abcd'], 'large.txt', { type: 'text/plain', lastModified: 123 })
  return value
}

const upload = (signal?: AbortSignal) => imgbedUpload(file(), '', 'default', 'cfr2', 'R2', () => {}, signal, 0)

beforeEach(() => {
  storage.clear()
  calls.length = 0
  parts.clear()
  pendingXhr = []
  failPart = null
  failNetwork = false
  completeStatus = 200
  statusParts = []
  sessionStatus = 200
  holdParts = false
  initCount = 0
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('XMLHttpRequest', MockXhr)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = init?.method ?? 'GET'
    calls.push({ method, url, body: init?.body })
    if (url.endsWith('/uploads/init')) {
      initCount += 1
      return json({ uploadId: 'session-1', partSize: 2, totalParts: 2, fileName: 'large.txt', size: 4, folder: '', nameType: 'default', channel: 'cfr2', channelName: 'R2', uploadedParts: [] })
    }
    if (url.endsWith('/manage/files/delete')) return json({ failed: ['foreign'] }, 207)
    if (url.endsWith('/uploads/gone')) return json({ ok: true })
    if (url.endsWith('/uploads/session-1')) {
      if (method === 'DELETE') return json({ ok: true })
      if (sessionStatus !== 200) return json({ error: { code: sessionStatus === 403 ? 'forbidden' : sessionStatus === 410 ? 'upload_session_failed' : 'expired', message: sessionStatus === 403 ? 'Forbidden' : sessionStatus === 410 ? 'Upload session failed' : 'Upload session expired' } }, sessionStatus)
      return json({ uploadId: 'session-1', partSize: 2, totalParts: 2, fileName: 'large.txt', size: 4, folder: '', nameType: 'default', channel: 'cfr2', channelName: 'R2', uploadedParts: statusParts })
    }
    if (url.endsWith('/complete')) return json({ src: '/imgbed/file/large.txt', id: 'large.txt' }, completeStatus)
    throw new Error(`Unexpected request: ${method} ${url}`)
  }))
})

afterEach(() => vi.unstubAllGlobals())

describe('imgbed resumable upload client contract', () => {
  it('keeps the session and completed parts after a network failure, then resumes without re-uploading them', async () => {
    failPart = 1
    failNetwork = true
    const failure = await upload().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ImgbedUploadError)
    expect((failure as ImgbedUploadError).resumable).toBe(true)
    expect(listImgbedUploadSessions()[0]).toMatchObject({ uploadId: 'session-1', status: 'interrupted', uploadedParts: [0] })
    expect(findImgbedUploadSession(file(), '', 'default', 'cfr2', 'R2')).toBe('session-1')
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)

    failNetwork = false
    failPart = null
    statusParts = [0]
    const before = calls.filter((call) => call.method === 'PUT').map((call) => call.url)
    const result = await upload()
    expect(calls.at(-1)?.url).toBe('/api/imgbed/uploads/session-1/complete')
    expect(result).toEqual([{ src: '/imgbed/file/large.txt', id: 'large.txt' }])
    const retried = calls.filter((call) => call.method === 'PUT').map((call) => call.url)
    expect(retried.slice(before.length)).toEqual(['/api/imgbed/uploads/session-1/parts/1'])
    expect(calls.filter((call) => call.url.endsWith('/uploads/init'))).toHaveLength(1)
    expect(listImgbedUploadSessions()).toEqual([])
  })

  it('restores from localStorage after refresh and preserves HTTP status, code and retryAfter', async () => {
    failPart = 1
    const failure = await upload().catch((error: unknown) => error as ImgbedUploadError)
    expect(failure).toMatchObject({ status: 503, code: 'unavailable', retryAfterMs: 2000, resumable: true })
    expect(listImgbedUploadSessions()[0]?.uploadId).toBe('session-1')
    statusParts = [0, 1]
    await upload()
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
    expect(calls.filter((call) => call.url.endsWith('/uploads/session-1') && call.method === 'GET')).toHaveLength(1)
  })

  it('does not re-upload parts when complete fails and never deletes that session implicitly', async () => {
    completeStatus = 500
    const failure = await upload().catch((error: unknown) => error as ImgbedUploadError)
    expect(failure).toMatchObject({ status: 500, resumable: false })
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2)
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    expect(listImgbedUploadSessions()[0]).toMatchObject({ status: 'failed', uploadedParts: [0, 1] })
  })

  it('deletes the server session only after explicit cancellation', async () => {
    holdParts = true
    const controller = new AbortController()
    const promise = upload(controller.signal)
    await vi.waitFor(() => expect(pendingXhr.length).toBeGreaterThan(0))
    controller.abort()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/uploads/session-1'))).toBe(true)
    expect(listImgbedUploadSessions()).toEqual([])
  })

  it('marks revoked permission and expired sessions without silently starting over', async () => {
    failPart = 1
    await upload().catch(() => undefined)
    sessionStatus = 403
    await expect(upload()).rejects.toMatchObject({ status: 403, code: 'forbidden', resumable: false })
    expect(listImgbedUploadSessions()[0]).toMatchObject({ status: 'forbidden', uploadedParts: [0] })
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false)
    expect(initCount).toBe(1)
  })

  it('forgets a failed resume session so clicking retry starts a fresh upload', async () => {
    failPart = 1
    await upload().catch(() => undefined)
    expect(listImgbedUploadSessions()[0]).toMatchObject({ uploadId: 'session-1', status: 'interrupted' })
    sessionStatus = 410
    await expect(upload()).rejects.toMatchObject({ status: 410, resumable: false })
    expect(listImgbedUploadSessions()).toEqual([])
    expect(initCount).toBe(1)
    sessionStatus = 200
    failPart = null
    const result = await upload()
    expect(initCount).toBe(2)
    expect(result).toEqual([{ src: '/imgbed/file/large.txt', id: 'large.txt' }])
  })

  it('exposes explicit cleanup and treats 207 as a successful partial-result response', async () => {
    const partial = await imgbedApi<{ failed: string[] }>('/api/imgbed/manage/files/delete', { method: 'POST', body: { ids: [] } })
    expect(partial).toEqual({ failed: ['foreign'] })
    await cancelImgbedUpload('gone')
    expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/uploads/gone'))).toBe(true)
  })
})
