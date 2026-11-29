// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebsshSftpEntry } from '../src/shared/webssh/types'
import { readSftpText } from '../src/client/features/webssh/sftp-text'

const entry: WebsshSftpEntry = {
  name: 'notes.txt',
  path: '/home/test/notes.txt',
  kind: 'file',
  size: 4,
  mtime: null,
  permissions: '-rw-r--r--',
  uid: null,
  gid: null,
  owner: '',
  group: '',
  longname: '',
}

afterEach(() => vi.unstubAllGlobals())

describe('SFTP text reads', () => {
  it('decodes a UTF-8 sequence split across streamed blocks', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(new Uint8Array([0x68, 0xc3]), { headers: { 'x-webssh-file-size': '4' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([0xa9, 0x21]), { headers: { 'x-webssh-file-size': '4' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(readSftpText('session', entry, 4)).resolves.toBe('hé!')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('aborts an in-flight download instead of accepting its late body', async () => {
    vi.stubGlobal('fetch', vi.fn((_path: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })))
    const controller = new AbortController()
    const reading = readSftpText('session', entry, 4, controller.signal)
    controller.abort()
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects invalid UTF-8 as binary', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([0xff]), {
      headers: { 'x-webssh-file-size': '1' },
    })))
    await expect(readSftpText('session', { ...entry, size: 1 }, 4)).rejects.toThrow()
  })
})
