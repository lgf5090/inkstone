// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'

type ProgressHandler = (event: { loaded: number; total: number; lengthComputable: boolean }) => void

class FakeXhr {
  static instances: FakeXhr[] = []
  method = ''
  url = ''
  status = 0
  responseText = ''
  responseType = ''
  aborted = false
  body: unknown
  headers: Record<string, string> = {}
  upload: { onprogress: ProgressHandler | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null

  constructor() {
    FakeXhr.instances.push(this)
  }

  open(method: string, url: string): void {
    this.method = method
    this.url = url
  }

  setRequestHeader(key: string, value: string): void {
    this.headers[key] = value
  }

  send(body?: unknown): void {
    this.body = body
  }

  abort(): void {
    if (this.aborted) return
    this.aborted = true
    this.onabort?.()
  }

  progress(loaded: number, total: number): void {
    this.upload.onprogress?.({ loaded, total, lengthComputable: true })
  }

  respond(status: number, body: string): void {
    this.status = status
    this.responseText = body
    this.onload?.()
  }
}

function audio(name: string, size = 100): File {
  return new File([new Uint8Array(size)], name, { type: 'audio/mpeg' })
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useMusicCloudUploads.setState({ tasks: [], revision: 0, paused: false })
  FakeXhr.instances = []
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
})

afterEach(async () => {
  await flush()
  useMusicCloudUploads.setState({ tasks: [], revision: 0, paused: false })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WebDAV and Alist XHR upload progress', () => {
  it('reports moving percentages through real uploadWithProgress for WebDAV store tasks and direct Alist calls', async () => {
    const webdavFile = audio('dav.mp3', 100)
    expect(useMusicCloudUploads.getState().addFiles([webdavFile], { kind: 'webdav', dir: '/Album' })).toBe(1)
    await flush()

    const davXhr = FakeXhr.instances.find((xhr) => xhr.url.includes('/api/music/drive/webdav/upload'))!
    expect(davXhr).toBeTruthy()
    expect(davXhr.method).toBe('PUT')
    const taskId = useMusicCloudUploads.getState().tasks[0]!.id

    davXhr.progress(25, 100)
    await flush()
    expect(useMusicCloudUploads.getState().tasks.find((t) => t.id === taskId)!.loaded).toBe(25)

    davXhr.progress(80, 100)
    await flush()
    expect(useMusicCloudUploads.getState().tasks.find((t) => t.id === taskId)!.loaded).toBe(80)

    davXhr.respond(200, JSON.stringify({ ok: true, path: '/Album/dav.mp3', track: null }))
    await flush()
    const doneTask = useMusicCloudUploads.getState().tasks.find((t) => t.id === taskId)!
    expect(doneTask.status).toBe('done')
    expect(doneTask.loaded).toBe(100)

    // Direct Alist upload call: percentages move 10 -> 60 before the server acknowledges.
    const alistPercents: number[] = []
    const alistPromise = musicApi.alistUpload('mount-1', '/Music', audio('alist.mp3', 200), {
      onProgress: (sent, total) => alistPercents.push(Math.round((sent / total) * 100)),
    })
    await flush()
    const alistXhr = FakeXhr.instances.find((xhr) => xhr.url.includes('/api/music/drive/alist/mount-1/upload'))!
    expect(alistXhr).toBeTruthy()
    alistXhr.progress(20, 200)
    alistXhr.progress(120, 200)
    alistXhr.respond(200, JSON.stringify({ ok: true, path: '/Music/alist.mp3' }))
    await expect(alistPromise).resolves.toBeTruthy()
    expect(alistPercents).toEqual([10, 60])
  })

  it('cancel aborts the in-flight XHR and marks the cloud task cancelled', async () => {
    expect(useMusicCloudUploads.getState().addFiles([audio('cancel.mp3', 50)], { kind: 'webdav', dir: '/Inbox' })).toBe(1)
    await flush()
    const task = useMusicCloudUploads.getState().tasks[0]!
    expect(task.status).toBe('uploading')
    const xhr = FakeXhr.instances[0]!

    useMusicCloudUploads.getState().cancel(task.id)
    expect(xhr.aborted).toBe(true)
    await flush()
    expect(useMusicCloudUploads.getState().tasks.find((entry) => entry.id === task.id)!.status).toBe('cancelled')

    // Direct API AbortSignal also aborts XHR and rejects the promise.
    const controller = new AbortController()
    const pending = musicApi.driveWebdavUpload('/Inbox', audio('direct.mp3', 40), { signal: controller.signal })
    await flush()
    const directXhr = FakeXhr.instances[FakeXhr.instances.length - 1]!
    controller.abort()
    expect(directXhr.aborted).toBe(true)
    await expect(pending).rejects.toThrow()
  })

  it('does not let a failed WebDAV file block the next queued upload from completing', async () => {
    useMusicCloudUploads.getState().addFiles([audio('bad.mp3', 30)], { kind: 'webdav', dir: '/Queue' })
    useMusicCloudUploads.getState().addFiles([audio('good.mp3', 30)], { kind: 'webdav', dir: '/Queue' })
    await flush()

    const badTask = useMusicCloudUploads.getState().tasks.find((t) => t.name === 'bad.mp3')!
    const badXhr = FakeXhr.instances.find((xhr) => decodeURIComponent(xhr.url).includes('bad.mp3'))!
    badXhr.respond(500, JSON.stringify({ message: 'disk full' }))
    await flush()
    expect(useMusicCloudUploads.getState().tasks.find((t) => t.id === badTask.id)!.status).toBe('failed')

    await flush()
    const goodXhr = FakeXhr.instances.find((xhr) => decodeURIComponent(xhr.url).includes('good.mp3'))!
    expect(goodXhr).toBeTruthy()
    goodXhr.progress(15, 30)
    goodXhr.respond(200, JSON.stringify({ ok: true, path: '/Queue/good.mp3' }))
    await flush()

    const goodTask = useMusicCloudUploads.getState().tasks.find((t) => t.name === 'good.mp3')!
    expect(goodTask.status).toBe('done')
    expect(goodTask.loaded).toBe(30)
  })
})
