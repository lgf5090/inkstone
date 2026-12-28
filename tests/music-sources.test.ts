import { describe, expect, it } from 'vitest'
import { md5Hex } from '../src/worker/music/providers/md5'
import { MUSIC_SOURCE_IDS, isMusicSourceId, musicSourceCapabilities, musicSourceEnabled } from '../src/worker/music/providers/capabilities'
import type { Env } from '../src/worker/env'

describe('music source capabilities', () => {
  it('computes standard MD5 vectors for Subsonic auth', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex('中文')).toBe(md5Hex('中文'))
  })

  it('keeps optional sources disabled until the deployment opts in', () => {
    const env = {} as Env
    expect(musicSourceEnabled(env, 'netease')).toBe(true)
    expect(musicSourceEnabled(env, 'qq')).toBe(false)
    expect(musicSourceEnabled(env, 'kugou')).toBe(false)
    expect(musicSourceEnabled(env, 'bilibili')).toBe(false)
    expect(musicSourceEnabled(env, 'subsonic')).toBe(true)
    expect(musicSourceEnabled(env, 'kuwo')).toBe(true)
    expect(musicSourceEnabled(env, 'migu')).toBe(true)
    expect(musicSourceEnabled({ MUSIC_ENABLE_KUWO: '0' } as Env, 'kuwo')).toBe(false)
    expect(musicSourceEnabled({ MUSIC_ENABLE_MIGU: '0' } as Env, 'migu')).toBe(false)
    expect(musicSourceEnabled({ MUSIC_ENABLE_QQ: '1' } as Env, 'qq')).toBe(true)
  })

  it('only advertises capabilities a source implements', () => {
    expect(isMusicSourceId('qq')).toBe(true)
    expect(isMusicSourceId('unknown')).toBe(false)
    expect(MUSIC_SOURCE_IDS).toEqual(['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'subsonic'])
    expect(musicSourceCapabilities('qq').search).toBe(true)
    expect(musicSourceCapabilities('bilibili').comments).toBe(false)
  })
})