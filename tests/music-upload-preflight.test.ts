import { describe, expect, it } from 'vitest'
import { planBatchUpload, resolveCloudTargetDir, summarizeSkippedReasons, suffixedUploadName, uniqueUploadFilename } from '../src/client/features/music/upload-preflight'

const MAX = 1000

function file(name: string, size: number, modified = 100): File {
  return new File([new Uint8Array(size)], name, { lastModified: modified, type: 'audio/mpeg' })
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
