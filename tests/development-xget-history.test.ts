// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearXgetHistory,
  loadXgetHistory,
  prependXgetHistory,
  removeXgetHistoryItem,
  saveXgetHistory,
  toggleXgetHistoryPin,
  type XgetHistoryItem,
} from '../src/client/features/development/xget/lib/history'

const USER_A = 'user-a'
const USER_B = 'user-b'

function item(index: number, overrides: Partial<XgetHistoryItem> = {}): XgetHistoryItem {
  return {
    url: `https://github.com/a/b/archive/${index}.zip`,
    result: `https://inkstone.test/api/development/xget/gh/a/b/archive/${index}.zip`,
    key: 'gh',
    time: 1_700_000_000_000 + index,
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
})

describe('the Xget conversion history', () => {
  it('is stored per account and never crosses accounts', () => {
    saveXgetHistory(USER_A, [item(1)])
    expect(loadXgetHistory(USER_A)).toHaveLength(1)
    expect(loadXgetHistory(USER_B)).toEqual([])
  })

  it('caps the list at ten entries and prepends the newest', () => {
    let history: XgetHistoryItem[] = []
    for (let index = 0; index < 12; index += 1) history = prependXgetHistory(USER_A, history, item(index))
    expect(history).toHaveLength(10)
    expect(history[0]?.url).toContain('/11.zip')
    expect(loadXgetHistory(USER_A)).toHaveLength(10)
  })

  it('drops entries from broken JSON, unknown platforms and bad timestamps', () => {
    localStorage.setItem('inkstone.development.xget.history.user-a', '{not json')
    expect(loadXgetHistory(USER_A)).toEqual([])

    localStorage.setItem(
      'inkstone.development.xget.history.user-a',
      JSON.stringify([
        item(1),
        { ...item(2), key: 'not-a-platform' },
        { ...item(3), time: Number.NaN },
        { ...item(4), url: '' },
        { ...item(5), result: 42 },
      ]),
    )
    const loaded = loadXgetHistory(USER_A)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.key).toBe('gh')
  })

  it('redacts credential-bearing query parameters before persisting', () => {
    const saved = prependXgetHistory(USER_A, [], item(1, {
      url: 'https://github.com/a/b.zip?access_token=secret-value&keep=1',
      result:
        'https://inkstone.test/api/development/xget/gh/a/b.zip?X-Amz-Signature=signature&X-Amz-Credential=credential&keep=1',
    }))
    expect(saved[0]?.url).not.toContain('access_token')
    expect(saved[0]?.url).toContain('keep=1')
    expect(saved[0]?.result).not.toContain('X-Amz-Signature')
    expect(saved[0]?.result).not.toContain('X-Amz-Credential')
    expect(saved[0]?.result).toContain('keep=1')
    expect(saved[0]?.redacted).toBe(true)
    expect(localStorage.getItem('inkstone.development.xget.history.user-a')).not.toContain(
      'secret-value',
    )
  })

  it('redacts legacy and GCS credential query keys by pattern', () => {
    const saved = prependXgetHistory(USER_A, [], item(1, {
      url: 'https://storage.googleapis.com/bucket/object.zip?X-Goog-Credential=cred&X-Goog-Signature=sig&api-key=key&keep=1',
    }))
    expect(saved[0]?.url).not.toContain('X-Goog-Credential')
    expect(saved[0]?.url).not.toContain('X-Goog-Signature')
    expect(saved[0]?.url).not.toContain('api-key')
    expect(saved[0]?.url).toContain('keep=1')
    expect(saved[0]?.redacted).toBe(true)
  })

  it('sanitizes legacy entries and URL userinfo when loading', () => {
    localStorage.setItem(
      'inkstone.development.xget.history.user-a',
      JSON.stringify([
        item(1, {
          url: 'https://user:pass@github.com/a/b.zip?api_key=legacy-key',
          result: 'https://inkstone.test/api/development/xget/gh/a/b.zip?token=legacy-token',
        }),
      ]),
    )
    const loaded = loadXgetHistory(USER_A)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.url).toBe('https://github.com/a/b.zip')
    expect(loaded[0]?.result).toBe('https://inkstone.test/api/development/xget/gh/a/b.zip')
    expect(loaded[0]?.redacted).toBe(true)
  })

  it('redacts CloudFront, Azure SAS and GitHub token parameters', () => {
    const saved = prependXgetHistory(USER_A, [], item(1, {
      url: 'https://dl.example/cf.zip?Policy=encoded-policy&Signature=cf-signature&Key-Pair-Id=K123&keep=1',
      result: 'https://blob.example/azure.zip?sv=2022&sp=r&sig=azure-signature&keep=1',
    }))
    expect(saved[0]?.url).not.toContain('Policy')
    expect(saved[0]?.url).not.toContain('Signature')
    expect(saved[0]?.url).not.toContain('Key-Pair-Id')
    expect(saved[0]?.result).not.toContain('sig=')
    expect(saved[0]?.url).toContain('keep=1')
    expect(saved[0]?.redacted).toBe(true)

    const github = prependXgetHistory(USER_A, [], item(2, {
      url: 'https://github.com/a/b/archive/main.zip?token=gh-secret&ref=main',
    }))
    expect(github[0]?.url).not.toContain('gh-secret')
    expect(github[0]?.url).toContain('ref=main')
  })

  it('pins entries at the top and removes a single entry', () => {
    const first = prependXgetHistory(USER_A, [], item(1))
    const second = prependXgetHistory(USER_A, first, item(2))
    const pinned = toggleXgetHistoryPin(USER_A, second, item(1).result)
    expect(pinned[0]?.result).toBe(item(1).result)
    expect(pinned[0]?.pinned).toBe(true)
    expect(loadXgetHistory(USER_A)[0]?.pinned).toBe(true)

    const removed = removeXgetHistoryItem(USER_A, pinned, item(2).result)
    expect(removed).toHaveLength(1)
    expect(removed[0]?.result).toBe(item(1).result)
  })

  it('clears only the current account', () => {
    saveXgetHistory(USER_A, [item(1)])
    saveXgetHistory(USER_B, [item(2)])
    clearXgetHistory(USER_A)
    expect(loadXgetHistory(USER_A)).toEqual([])
    expect(loadXgetHistory(USER_B)).toHaveLength(1)
  })

  it('dedupes the same URL and reports storage failures', () => {
    const first = prependXgetHistory(USER_A, [], item(1))
    const second = prependXgetHistory(USER_A, first, {
      ...item(1),
      time: item(1).time + 10,
    })
    expect(second).toHaveLength(1)
    expect(second[0]?.time).toBe(item(1).time + 10)

    const onError = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    saveXgetHistory(USER_A, [item(2)], onError)
    expect(onError).toHaveBeenCalledTimes(1)
    setItem.mockRestore()
    warn.mockRestore()
  })

  it('does nothing without a signed-in account', () => {
    expect(loadXgetHistory(null)).toEqual([])
    expect(prependXgetHistory(null, [], item(1))).toHaveLength(1)
    expect(localStorage.length).toBe(0)
  })
})
