import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attachment } from '@shared/types'

const mem = new Map<string, unknown>()
const delMock = vi.fn(async (key: string) => { mem.delete(key) })
vi.mock('idb-keyval', () => ({
  get: vi.fn(async (key: string) => mem.get(key)),
  set: vi.fn(async (key: string, value: unknown) => { mem.set(key, value) }),
  del: (key: string) => delMock(key),
  update: vi.fn(),
}))
vi.mock('./db-storage', () => ({
  KEY: {
    offlineAttachmentIndex: 'offlineAttachmentIndex',
    offlineAttachment: (id: string) => `offlineAttachment:${id}`,
  },
  store: {},
  userScopedKey: (key: string) => key,
}))
vi.mock('./api-notes', () => ({ notesApi: { files: { list: vi.fn(async () => ({ files: [], nextCursor: null })) } } }))
vi.mock('./i18n', () => ({ t: (key: string) => key }))

import {
  cacheNoteAttachments,
  clearOfflineAttachments,
  extractAttachmentRefs,
  offlineAttachmentStats,
  offlineReadiness,
  quotaBytesFromMb,
  useOfflineAttachments,
  OFFLINE_ATTACHMENT_QUOTA_DEFAULT_MB,
} from './offline-attachments'

function attachment(id: string, size: number, extra: Partial<Attachment> = {}): Attachment {
  return {
    id,
    noteId: null,
    filename: `${id}.png`,
    mime: 'image/png',
    size,
    width: null,
    height: null,
    url: `/api/files/${id}`,
    createdAt: 0,
    ...extra,
  }
}

beforeEach(() => {
  mem.clear()
  delMock.mockClear()
  useOfflineAttachments.setState({ index: { entries: {}, noteAttachments: {} }, ready: false })
})

describe('offline attachments', () => {
  it('extracts attachment ids and wiki/markdown asset names', () => {
    const refs = extractAttachmentRefs(`![a](/api/files/${'a'.repeat(26)}) ![[photo.png|300]] ![[folder/doc.pdf]] [![x](${encodeURI('/assets/voice.mp3')})]`)
    expect(refs.ids).toContain('a'.repeat(26))
    expect(refs.names).toEqual(expect.arrayContaining(['photo.png', 'doc.pdf', 'voice.mp3']))
  })

  it('clamps quota to the supported range', () => {
    expect(quotaBytesFromMb(OFFLINE_ATTACHMENT_QUOTA_DEFAULT_MB)).toBe(200 * 1024 * 1024)
    expect(quotaBytesFromMb(1)).toBe(10 * 1024 * 1024)
    expect(quotaBytesFromMb(99999)).toBe(2048 * 1024 * 1024)
  })

  it('skips encrypted and oversize attachments without fetching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const noteId = 'n'.repeat(26)
    const result = await cacheNoteAttachments(noteId, [
      attachment('enc', 10, { encryption: 'note-lock-v1' }),
      attachment('big', 60 * 1024 * 1024),
    ], 200 * 1024 * 1024)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.skippedEncrypted).toBe(1)
    expect(result.skippedOversize).toBe(1)
    expect(offlineReadiness(noteId, true, useOfflineAttachments.getState().index)).toBe('text')
    vi.unstubAllGlobals()
  })

  it('evicts least recently used entries over quota and clears cached blobs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['123456']) })))
    const noteA = 'a'.repeat(26)
    const noteB = 'b'.repeat(26)
    const first = await cacheNoteAttachments(noteA, [attachment('file-a', 6)], 10)
    expect(first.cached).toBe(1)
    const second = await cacheNoteAttachments(noteB, [attachment('file-b', 6)], 10)
    expect(second.cached).toBe(1)
    expect(second.skippedQuota).toBe(0)
    const index = useOfflineAttachments.getState().index
    expect(Object.keys(index.entries)).toEqual(['file-b'])
    expect(delMock).toHaveBeenCalledWith('offlineAttachment:file-a')
    expect(offlineReadiness(noteB, true, index)).toBe('complete')
    expect(offlineReadiness(noteA, true, index)).toBe('text')
    expect(offlineAttachmentStats(index).count).toBe(1)
    await clearOfflineAttachments()
    expect(useOfflineAttachments.getState().index.entries).toEqual({})
    expect(delMock).toHaveBeenCalledWith('offlineAttachment:file-b')
    vi.unstubAllGlobals()
  })
})