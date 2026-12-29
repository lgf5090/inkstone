import { describeUploadError } from '../src/client/features/music/store/uploads'
import { ApiError } from '../src/client/lib/api-core'
import { initI18n } from '../src/client/lib/i18n'
import { musicText } from '../src/client/features/music/components/labels'
import { describe, expect, it } from 'vitest'
import { planBatchUpload, resolveCloudTargetDir, summarizeSkippedReasons, suffixedUploadName, uniqueUploadFilename } from '../src/client/features/music/upload-preflight'
import { buildSidecarIndex, pairSidecars } from '../src/client/features/music/upload-sidecars'

const MAX = 1000

function file(name: string, size: number, modified = 100, type = 'audio/mpeg'): File {
  return new File([new Uint8Array(size)], name, { lastModified: modified, type })
}

function inFolder<T extends File>(entry: T, relativePath: string): T {
  Object.defineProperty(entry, 'webkitRelativePath', { value: relativePath, configurable: true })
  return entry
}

describe('upload preflight', () => {
  it('filters non-audio, empty and oversized files before upload and groups skip reasons', () => {
    const plan = planBatchUpload({
      files: [file('a.mp3', 100), file('note.txt', 20), file('zero.flac', 0), file('huge.flac', 2000), file('a.mp3', 100)],
      maxFileBytes: MAX,
    })
    expect(plan.accepted.map((item) => item.name)).toEqual(['a.mp3'])
    expect(summarizeSkippedReasons(plan.skipped)).toEqual({ unsupported: 1, empty: 1, too_large: 1, duplicate: 1 })
  })

  it('renames conflicts deterministically or skips them when asked', () => {
    const existing = ['song.mp3', 'Song (2).mp3']
    const renamed = planBatchUpload({ files: [file('Song.mp3', 100)], maxFileBytes: MAX, existingNames: existing, conflictStrategy: 'rename' })
    expect(renamed.accepted[0]?.name).toBe('Song (3).mp3')
    expect(renamed.conflictsRenamed).toBe(1)
    const skipped = planBatchUpload({ files: [file('song.mp3', 100)], maxFileBytes: MAX, existingNames: existing, conflictStrategy: 'skip' })
    expect(skipped.accepted).toHaveLength(0)
    expect(skipped.skipped[0]?.reason).toBe('conflict')
    expect(uniqueUploadFilename('a.tar.mp3', new Set(['a.tar.mp3']))).toBe('a.tar (2).mp3')
  })

  it('keeps lyric and cover sidecars paired after a conflicting audio file is renamed', () => {
    const audio = inFolder(file('Song.flac', 100), 'Album/Song.flac')
    const lyric = inFolder(file('Song.lrc', 20, 100, 'text/plain'), 'Album/Song.lrc')
    const cover = inFolder(file('Song.jpg', 10, 100, 'image/jpeg'), 'Album/Song.jpg')
    const plan = planBatchUpload({
      files: [audio, lyric, cover],
      maxFileBytes: MAX,
      existingNames: ['Song.flac'],
    })
    expect(plan.accepted.map((item) => item.name)).toEqual(['Song (2).flac'])
    expect(plan.sidecars.files).toEqual([lyric, cover])
    const pair = pairSidecars(plan.accepted[0]!, buildSidecarIndex(plan.sidecars.files))
    expect(pair.lyricFile).toBe(lyric)
    expect(pair.coverFile).toBe(cover)
  })

  it('resolves relative folders safely and generates conflict suffixes', () => {
    expect(resolveCloudTargetDir('music', 'Album/CD1/track.mp3')).toBe('music/Album/CD1')
    expect(resolveCloudTargetDir('music', 'track.mp3')).toBe('music')
    expect(resolveCloudTargetDir('music', '../escape/track.mp3')).toBeNull()
    expect(suffixedUploadName('track.flac', 3)).toBe('track (3).flac')
  })

  it('stops spending estimated capacity once remaining quota is exhausted', () => {
    const plan = planBatchUpload({
      files: [file('a.mp3', 60), file('b.mp3', 60), file('c.mp3', 20)],
      maxFileBytes: MAX,
      capacityRemainingBytes: 90,
    })
    expect(plan.accepted.map((item) => item.name)).toEqual(['a.mp3', 'c.mp3'])
    expect(plan.skipped).toEqual([{ name: 'b.mp3', reason: 'quota' }])
  })
})
describe('UPL-06 structured upload error localization', () => {
  it('maps 413 quota, explicit quota code, and network TypeError to localized messages without raw English', async () => {
    await initI18n()
    const quotaNotice = musicText('music.upload.error.quota')
    expect(describeUploadError(new ApiError(413, 'request_too_large', 'Quota exceeded for key user/a.mp3'))).toBe(quotaNotice)
    expect(describeUploadError(new ApiError(400, 'music_quota_exceeded', 'Quota exceeded for key...'))).toBe(quotaNotice)
    const generic = describeUploadError(new ApiError(400, 'unknown_code', 'Some raw English server failure'))
    expect(generic).toContain(musicText('music.upload.error.generic'))
    expect(generic).not.toContain('Some raw English server failure')
    expect(describeUploadError(new TypeError('Failed to fetch'))).toBe(musicText('music.upload.error.network'))
  })
})
