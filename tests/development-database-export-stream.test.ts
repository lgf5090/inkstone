// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ downloadBlob: vi.fn() }))

vi.mock('../src/client/features/development/database/export-utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/development/database/export-utils')>(),
  downloadBlob: mocks.downloadBlob,
}))

import { createExportSink, JsonStreamEncoder } from '../src/client/features/development/database/export-stream'

afterEach(() => {
  Reflect.deleteProperty(window, 'showSaveFilePicker')
  mocks.downloadBlob.mockReset()
})

describe('database Studio streaming export', () => {
  it('encodes JSON rows incrementally and preserves escaping', () => {
    const encoder = new JsonStreamEncoder()
    const chunks = [
      encoder.write(['id', 'text'], [[1, 'a"b'], [2, null]]),
      encoder.write(['id', 'text'], [[3, 'c']]),
      encoder.finish(),
    ]
    expect(JSON.parse(chunks.join(''))).toEqual([
      { id: 1, text: 'a"b' },
      { id: 2, text: null },
      { id: 3, text: 'c' },
    ])
  })

  it('writes 50,000 rows directly to a FileSystemWritableFileStream in chunks', async () => {
    const write = vi.fn(async () => undefined)
    const close = vi.fn(async () => undefined)
    const abort = vi.fn(async () => undefined)
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: vi.fn(async () => ({ createWritable: async () => ({ write, close, abort }) })),
    })
    const sink = await createExportSink('target.csv', 'text/csv;charset=utf-8')
    expect(sink?.direct).toBe(true)
    let rows = 0
    for (let page = 0; page < 5_000; page += 1) {
      const chunk = Array.from({ length: 10 }, (_, index) => `${rows + index + 1},row`).join('\r\n')
      rows += 10
      await sink!.write(chunk)
    }
    await sink!.close()
    expect(rows).toBe(50_000)
    expect(write).toHaveBeenCalledTimes(5_000)
    expect(close).toHaveBeenCalledTimes(1)
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('keeps page chunks separate in the Blob fallback download', async () => {
    const sink = await createExportSink('target.json', 'application/json;charset=utf-8')
    expect(sink?.direct).toBe(false)
    await sink!.write('[\n{"id":1}')
    await sink!.write(',\n{"id":2}\n]')
    await sink!.close()
    expect(mocks.downloadBlob).toHaveBeenCalledTimes(1)
    const [filename, blob] = mocks.downloadBlob.mock.calls[0] as [string, Blob]
    expect(filename).toBe('target.json')
    expect(await blob.text()).toBe('[\n{"id":1},\n{"id":2}\n]')
  })

  it('returns null when the save picker is cancelled', async () => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: vi.fn(async () => {
        const error = new Error('cancelled')
        error.name = 'AbortError'
        throw error
      }),
    })
    await expect(createExportSink('target.csv', 'text/csv')).resolves.toBeNull()
  })
})