import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MUSIC_LIMITS } from '../src/shared/music/constants'
import { initI18n } from '../src/client/lib/i18n'
import {
  SIDE_CAR_ACCEPT,
  buildSidecarIndex,
  collectSidecars,
  loadSidecarLyricText,
  mergeSidecarLyrics,
  pairSidecars,
} from '../src/client/features/music/upload-sidecars'
import { planBatchUpload } from '../src/client/features/music/upload-preflight'
import { scanFolderFiles } from '../src/client/features/music/player/folder-scan'
import { collectDroppedFiles } from '../src/client/features/music/player/drop-folder'
import { buildFolderRescanPreview } from '../src/client/features/music/pages/parts/UploadsPageParts'
import { parseUploadMetadata, type UploadMetadata } from '../src/client/features/music/upload-metadata'
import { useMusicUploads } from '../src/client/features/music/store/uploads'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(),
}))

function jpegBytes(seed: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    0x00, 0x02,
    0x00, 0x03,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    seed, 0xff, 0xd9,
  ])
}

function metadataFor(title: string, overrides: Partial<UploadMetadata> = {}): UploadMetadata {
  return {
    title,
    artists: ['胡彦斌'],
    album: '',
    durationMs: 180_000,
    format: 'flac',
    bitrate: null,
    cover: null,
    gainDb: 0,
    peak: 1,
    loudnessSource: null,
    lyrics: '',
    tlyric: '',
    albumArtist: '',
    ...overrides,
  }
}

const JPEG_ONE = jpegBytes(1)
const JPEG_TWO = jpegBytes(2)

function makeFile(name: string, body: BlobPart, type: string, relativePath?: string): File {
  const file = new File([body], name, { type, lastModified: 1_700_000_000_000 })
  if (relativePath) Object.defineProperty(file, 'webkitRelativePath', { value: relativePath })
  return file
}

function moonlightFiles(): { audio: File; jpg: File; lrc: File; lrcx: File; all: File[] } {
  const audio = makeFile('月光 - 胡彦斌.flac', new Uint8Array([0x66, 0x4c, 0x61, 0x43, 1, 2, 3]), 'audio/flac')
  const jpg = makeFile('月光 - 胡彦斌.jpg', JPEG_ONE, 'image/jpeg')
  const lrc = makeFile('月光 - 胡彦斌.lrc', '[00:17.48]月光把天空照亮\n[00:20.00]洒下一片光芒', 'text/plain')
  const lrcx = makeFile('月光 - 胡彦.lrcx', '[line:0]不是标准LRC', 'text/plain')
  return { audio, jpg, lrc, lrcx, all: [audio, jpg, lrc, lrcx] }
}

beforeEach(async () => {
  await initI18n()
  vi.mocked(parseUploadMetadata).mockReset()
  vi.mocked(parseUploadMetadata).mockImplementation(async (file: File) => ({
    ok: true as const,
    data: metadataFor(file.name.replace(/\.flac$/i, '')),
  }))
  useMusicUploads.getState().reset()
})

describe('upload sidecar collection and pairing', () => {
  it('splits moonlight .lrc and cover .jpg from audio, and isolates non-standard .lrcx without calling it unsupported', () => {
    const { audio, jpg, lrc, lrcx, all } = moonlightFiles()
    const collected = collectSidecars(all)
    expect(collected.images.map((file) => file.name)).toEqual(['月光 - 胡彦斌.jpg'])
    expect(collected.lyrics.map((file) => file.name)).toEqual(['月光 - 胡彦斌.lrc'])
    expect(collected.files.map((file) => file.name)).toEqual(['月光 - 胡彦斌.jpg', '月光 - 胡彦斌.lrc'])
    expect(collected.ignoredLrcx.map((file) => file.name)).toEqual(['月光 - 胡彦.lrcx'])

    const plan = planBatchUpload({ files: all, maxFileBytes: MUSIC_LIMITS.uploadMaxBytes })
    expect(plan.accepted.map((file) => file.name)).toEqual(['月光 - 胡彦斌.flac'])
    expect(plan.skipped).toEqual([])
    expect(plan.totalBytes).toBe(audio.size)
    expect(plan.sidecars.ignoredLrcx.map((file) => file.name)).toEqual([lrcx.name])

    const pair = pairSidecars(audio, buildSidecarIndex(plan.sidecars.files))
    expect(pair.coverFile?.name).toBe(jpg.name)
    expect(pair.lyricFile?.name).toBe(lrc.name)
    expect(pair.coverSource).toBe('same-stem')
  })

  it('includes sidecar extensions in picker accept and keeps lrcx out of automatic pairing', () => {
    expect(SIDE_CAR_ACCEPT).toContain('.lrc')
    expect(SIDE_CAR_ACCEPT).toContain('.jpg')
    expect(SIDE_CAR_ACCEPT).toContain('.webp')
    expect(SIDE_CAR_ACCEPT).not.toContain('.lrcx')

    const audio = makeFile('Song.flac', new Uint8Array([1, 2, 3]), 'audio/flac')
    const onlyLrcx = makeFile('Song.lrcx', 'unparsed', 'text/plain')
    const pair = pairSidecars(audio, buildSidecarIndex(collectSidecars([audio, onlyLrcx]).files))
    expect(pair.lyricFile).toBeNull()
  })

  it('normalizes case, trailing dots/spaces and NFC, strips only the final extension and stays within the directory', () => {
    const audio = makeFile('Artist - Song.title.flac', new Uint8Array([1, 2]), 'audio/flac', 'Album/Artist - Song.title.flac')
    const wrongFirstDotStem = makeFile('Artist.lrc', '[00:01.00]wrong', 'text/plain', 'Album/Artist.lrc')
    const lrc = makeFile('ARTIST - SONG.TITLE .LRC', '[00:01.00]right', 'text/plain', 'Album/ARTIST - SONG.TITLE .LRC')
    const nfcAudio = makeFile('Cafe\u0301.flac', new Uint8Array([1, 2]), 'audio/flac', 'Album/Cafe\u0301.flac')
    const nfcLrc = makeFile('caf\u00e9.lrc', '[00:02.00]nfc', 'text/plain', 'Album/caf\u00e9.lrc')
    const otherDirLrc = makeFile('Artist - Song.title.lrc', '[00:03.00]other dir', 'text/plain', 'OtherDir/Artist - Song.title.lrc')

    const index = buildSidecarIndex([wrongFirstDotStem, lrc, nfcAudio, nfcLrc, otherDirLrc])
    expect(pairSidecars(audio, index).lyricFile?.name).toBe('ARTIST - SONG.TITLE .LRC')
    expect(pairSidecars(nfcAudio, index).lyricFile?.name).toBe('caf\u00e9.lrc')
  })

  it('prefers same-stem images over folder defaults, picks a deterministic image extension and marks folder defaults', () => {
    const trackA = makeFile('A.flac', new Uint8Array([1]), 'audio/flac', 'Disc1/A.flac')
    const trackB = makeFile('B.flac', new Uint8Array([1]), 'audio/flac', 'Disc1/B.flac')
    const aJpg = makeFile('A.jpg', JPEG_ONE, 'image/jpeg', 'Disc1/A.jpg')
    const aWebp = makeFile('A.webp', new Uint8Array([1]), 'image/webp', 'Disc1/A.webp')
    const folderCover = makeFile('cover.jpg', JPEG_TWO, 'image/jpeg', 'Disc1/cover.jpg')
    const folderAlt = makeFile('folder.png', new Uint8Array([1]), 'image/png', 'Disc1/folder.png')

    const forward = pairSidecars(trackA, buildSidecarIndex([trackA, aWebp, aJpg, folderCover, folderAlt]))
    const reversed = pairSidecars(trackA, buildSidecarIndex([folderAlt, folderCover, aJpg, aWebp, trackA]))
    expect(forward.coverFile?.name).toBe('A.jpg')
    expect(reversed.coverFile?.name).toBe('A.jpg')
    expect(forward.coverSource).toBe('same-stem')

    const fallback = pairSidecars(trackB, buildSidecarIndex([trackB, folderAlt, folderCover]))
    expect(fallback.coverFile?.name).toBe('cover.jpg')
    expect(fallback.coverSource).toBe('folder-default')
  })

  it('decodes UTF-16LE LRC bytes and never overwrites embedded timed lyrics with a sidecar', async () => {
    const text = '[00:17.48]月光\n第二行'
    const utf16 = new Uint8Array(2 + text.length * 2)
    utf16[0] = 0xff
    utf16[1] = 0xfe
    const view = new DataView(utf16.buffer)
    for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i), true)
    const decoded = await loadSidecarLyricText(new File([utf16], 'moon.lrc'))
    expect(decoded).toContain('[00:17.48]月光')

    expect(mergeSidecarLyrics('', decoded)).toBe(decoded)
    expect(mergeSidecarLyrics('纯文本无时间戳', decoded)).toBe(decoded)
    expect(mergeSidecarLyrics('[00:01.00]内嵌同步', decoded)).toBe('[00:01.00]内嵌同步')
    expect(mergeSidecarLyrics('', '没有时间标签的侧车词')).toBe('')
  })
})

describe('three upload entry paths carry sidecars to addFiles', () => {
  it('keeps audio-only scan index/diff fields intact while exposing sidecars, and merge preview passes them on', () => {
    const audio = makeFile('01.mp3', new Uint8Array([1, 2]), 'audio/mpeg', 'Album/01.mp3')
    const lrc = makeFile('01.lrc', '[00:01.00]hi', 'text/plain', 'Album/01.lrc')
    const cover = makeFile('cover.jpg', JPEG_ONE, 'image/jpeg', 'Album/cover.jpg')
    const lrcx = makeFile('01.lrcx', 'x', 'text/plain', 'Album/01.lrcx')
    const other = makeFile('readme.txt', 'x', 'text/plain', 'Album/readme.txt')

    const scan = scanFolderFiles([audio, lrc, cover, lrcx, other], {})
    expect(scan.changed.map((file) => file.name)).toEqual(['01.mp3'])
    expect(scan.skipped).toBe(0)
    expect(Object.keys(scan.index)).toEqual(['Album/01.mp3'])
    expect(scan.sidecars.map((file) => file.name)).toEqual(['01.lrc', 'cover.jpg'])

    localStorage.clear()
    const preview = buildFolderRescanPreview([audio, lrc, cover, lrcx, other])
    expect(preview.changed.map((file) => file.name)).toEqual(['01.mp3', '01.lrc', 'cover.jpg'])
    expect(preview.addedCount).toBe(1)
  })

  it('passes sidecar files through drag-and-drop collection unchanged', async () => {
    const { all } = moonlightFiles()
    const dropped = await collectDroppedFiles([], all)
    expect(dropped.map((file) => file.name).sort()).toEqual(all.map((file) => file.name).sort())
  })

  it('attaches paired sidecar cover and LRC to queue items, preferring embedded cover and timed lyrics', async () => {
    const { audio, jpg, lrc } = moonlightFiles()
    const embeddedPng = new Blob([JPEG_TWO], { type: 'image/jpeg' })

    await useMusicUploads.getState().addFiles([audio, jpg, lrc])
    const first = useMusicUploads.getState().items[0]
    expect(first?.status).toBe('ready')
    expect(first?.lyrics).toContain('[00:17.48]月光把天空照亮')
    expect(first?.cover?.size).toBe(jpg.size)
    expect(useMusicUploads.getState().preflightSkipped).toEqual([])

    const secondAudio = makeFile('内嵌.flac', new Uint8Array([7, 7]), 'audio/flac')
    const secondJpg = makeFile('内嵌.jpg', JPEG_ONE, 'image/jpeg')
    const secondLrc = makeFile('内嵌.lrc', '[00:09.00]侧车不应覆盖', 'text/plain')
    vi.mocked(parseUploadMetadata).mockImplementationOnce(async () => ({
      ok: true as const,
      data: metadataFor('内嵌', {
        cover: embeddedPng,
        lyrics: '[00:00.50]内嵌已有同步歌词',
      }),
    }))
    await useMusicUploads.getState().addFiles([secondAudio, secondJpg, secondLrc])
    const items = useMusicUploads.getState().items
    const embeddedItem = items.find((item) => item.file.name === '内嵌.flac')
    expect(embeddedItem?.cover).toBe(embeddedPng)
    expect(embeddedItem?.lyrics).toBe('[00:00.50]内嵌已有同步歌词')
  })
})
