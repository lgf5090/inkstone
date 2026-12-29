// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clusterOcrLines, type PlaylistOcrWord } from '../src/client/features/music/playlist-ocr'

const mocks = vi.hoisted(() => ({ createWorker: vi.fn() }))

vi.mock('tesseract.js', () => ({ createWorker: mocks.createWorker }))

function word(text: string, x0: number, y0: number, x1: number, y1: number): PlaylistOcrWord {
  return { text, x0, y0, x1, y1, confidence: 90 }
}

function rawWord(text: string, x0: number, y0: number, x1: number, y1: number) {
  return { text, confidence: 90, bbox: { x0, y0, x1, y1 } }
}

function recognizeData() {
  return {
    data: {
      blocks: [{
        paragraphs: [{
          lines: [
            {
              words: [
                rawWord('Track', 60, 42, 110, 64),
                rawWord('One', 120, 40, 170, 62),
              ],
            },
            {
              words: [
                rawWord('Artist', 62, 81, 130, 104),
              ],
            },
          ],
        }],
      }],
      text: '',
    },
  }
}

beforeEach(() => {
  mocks.createWorker.mockReset()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 600, close: vi.fn() })))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('playlist screenshot OCR (F-08)', () => {
  it('clusters words into cleaned lines by their y coordinates despite jitter and UI noise', () => {
    const lines = clusterOcrLines([
      word('03:45', 200, 39, 250, 62),
      word('Second', 60, 120, 140, 142),
      word('One', 120, 40, 170, 62),
      word('Track', 60, 42, 110, 64),
      word('播放', 60, 160, 100, 182),
      word('Artist', 62, 81, 130, 104),
    ])
    expect(lines).toEqual(['Track One', 'Artist', 'Second'])
    expect(clusterOcrLines([])).toEqual([])
  })

  it('uses the local chi_sim+eng worker first and falls back to local eng with an explicit flag', async () => {
    vi.resetModules()
    mocks.createWorker
      .mockRejectedValueOnce(new Error('chi_sim model missing'))
      .mockResolvedValueOnce({ recognize: vi.fn(async () => recognizeData()) })
    const { PlaylistOcrError, recognizePlaylistScreenshot } = await import('../src/client/features/music/playlist-ocr')
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    const progress = vi.fn()
    const result = await recognizePlaylistScreenshot(file, progress)

    expect(mocks.createWorker).toHaveBeenNthCalledWith(1, 'chi_sim+eng', 1, expect.objectContaining({
      workerPath: '/vendor/tesseract/worker.min.js',
      corePath: '/vendor/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js',
      langPath: '/vendor/tesseract/',
      gzip: true,
    }))
    expect(mocks.createWorker).toHaveBeenNthCalledWith(2, 'eng', 1, expect.objectContaining({
      workerPath: '/vendor/tesseract/worker.min.js',
      langPath: '/vendor/tesseract/',
    }))
    expect(result).toEqual({ text: 'Track One\nArtist', language: 'eng', fallback: true })
    expect(progress).toHaveBeenCalled()

    await expect(recognizePlaylistScreenshot(new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' })))
      .rejects.toBeInstanceOf(PlaylistOcrError)
  })

  it('reports the Chinese model when available and throws a clean error when no lines survive', async () => {
    vi.resetModules()
    const recognize = vi.fn(async () => recognizeData())
    mocks.createWorker.mockResolvedValueOnce({ recognize })
    const { PlaylistOcrError, recognizePlaylistScreenshot } = await import('../src/client/features/music/playlist-ocr')
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    const result = await recognizePlaylistScreenshot(file)
    expect(result).toEqual({ text: 'Track One\nArtist', language: 'chi_sim+eng', fallback: false })
    expect(recognize).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), {}, { blocks: true, text: true })

    vi.resetModules()
    mocks.createWorker.mockReset()
    mocks.createWorker.mockResolvedValueOnce({
      recognize: vi.fn(async () => ({ data: { blocks: [], text: '  ' } })),
    })
    const emptyModule = await import('../src/client/features/music/playlist-ocr')
    await expect(emptyModule.recognizePlaylistScreenshot(file)).rejects.toBeInstanceOf(emptyModule.PlaylistOcrError)
  })
})
