import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Cover } from '../src/client/features/music/components/Cover'
import { ServerUploadRow, UploadQueueRow } from '../src/client/features/music/pages/parts/UploadsPageParts'
import { renderElement } from '../src/client/lib/test-render'
import type { MusicUpload } from '../src/shared/music/model'
import type { QueueItem } from '../src/client/features/music/store/uploads'

const upload: MusicUpload = {
  id: 'u1', filename: 'song.flac', mime: 'audio/flac', size: 10, format: 'flac', status: 'completed',
  r2Key: 'music/song.flac', trackId: 't1', coverKey: 'music/cover/u1.jpg', error: '',
  createdAt: 1, updatedAt: 7,
}

const queueItem = {
  id: 'q1', file: new File(['x'], 'song.flac'), format: 'flac', title: 'Song', artists: [], album: '',
  durationMs: 1, bitrate: null, cover: null, lyrics: '', status: 'done', progress: 100,
  loadedBytes: 1, speedBps: 0, etaSeconds: null, error: null, errorCode: null, note: null,
  duplicate: null, uploadId: 'u1', targetDir: '',
  track: { id: 't1', updatedAt: 9 },
} as unknown as QueueItem

afterEach(() => {
  vi.useRealTimers()
})

describe('upload cover rendering and recovery', () => {
  it('uses versioned track cover URLs for completed queue and server upload rows', () => {
    const server = renderElement(
      <ServerUploadRow upload={upload} onAbort={() => undefined} onResumeFile={() => undefined} />,
    )
    const serverImg = server.container.querySelector('img')!
    expect(serverImg.getAttribute('src')).toContain('/api/music/media/cover/t1')
    expect(serverImg.getAttribute('src')).toContain('v=7')
    expect(serverImg.getAttribute('src')).toContain('u1.jpg')
    server.unmount()

    const queue = renderElement(
      <ul>
        <UploadQueueRow
          item={queueItem}
          onEdit={() => undefined}
          onUpload={() => undefined}
          onRetry={() => undefined}
          onCancel={() => undefined}
          onRemove={() => undefined}
          onPause={() => undefined}
          onResume={() => undefined}
        />
      </ul>,
    )
    const queueImg = queue.container.querySelector('img')!
    expect(queueImg.getAttribute('src')).toContain('/api/music/media/cover/t1')
    expect(queueImg.getAttribute('src')).not.toContain('blob:')
    queue.unmount()
  })

  it('recovers a failed cover after cooldown or when the version changes', () => {
    vi.useFakeTimers()
    const view = renderElement(<Cover trackId="t1" version={1} />)
    const fail = (): void => {
      const img = view.container.querySelector('img')
      if (img) act(() => { img.dispatchEvent(new Event('error')) })
    }
    fail()
    fail()
    expect(view.container.querySelector('img')).toBeNull()

    view.rerender(<Cover trackId="t1" version={2} />)
    const img = view.container.querySelector('img')!
    expect(img.getAttribute('src')).toContain('v=2')

    fail()
    fail()
    expect(view.container.querySelector('img')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(view.container.querySelector('img')).not.toBeNull()
    view.unmount()
  })
})