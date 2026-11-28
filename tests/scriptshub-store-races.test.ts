// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/client/features/scriptshub/api', () => ({
  scriptshubApi: {
    listSnippets: vi.fn(),
    getSnippet: vi.fn(),
    saveSnippet: vi.fn(),
    overview: vi.fn(),
  },
}))

import { scriptshubApi } from '../src/client/features/scriptshub/api'
import { useScriptsHub } from '../src/client/features/scriptshub/store'
import type { ScriptListResponse } from '../src/shared/scriptshub/types'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function detail(id: string) {
  return {
    id,
    rev: 1,
    rowVersion: 0,
    title: id,
    description: '',
    folderId: null,
    language: 'shell' as const,
    sourceUrl: '',
    notes: '',
    tags: [],
    files: [],
    revisionCount: 1,
    publications: [],
    isFavorite: false,
    isPinned: false,
    isDeprecated: false,
    copyCount: 0,
    downloadCount: 0,
    fileCount: 0,
    preview: '',
    charCount: 0,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    deletedAt: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useScriptsHub.setState({
    overview: null,
    overviewLoading: false,
    overviewError: null,
    snippets: [],
    total: 0,
    query: { search: '', folderId: null, tagId: null, quick: 'all', sort: 'updated', limit: 50, offset: 0 },
    selectedId: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    listLoading: false,
    listError: null,
  })
})

describe('ScriptsHub request ordering', () => {
  it('records overview failures without creating an unhandled rejection', async () => {
    vi.mocked(scriptshubApi.overview).mockRejectedValueOnce(new Error('offline'))
    await expect(useScriptsHub.getState().refreshOverview()).resolves.toBeUndefined()
    expect(useScriptsHub.getState().overviewError).toBe('offline')
    expect(useScriptsHub.getState().overviewLoading).toBe(false)
  })

  it('ignores an older list response that arrives after the newest query', async () => {
    const older = deferred<ScriptListResponse>()
    const newer = deferred<ScriptListResponse>()
    vi.mocked(scriptshubApi.listSnippets)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)

    const first = useScriptsHub.getState().loadList({ search: 'old' })
    const second = useScriptsHub.getState().loadList({ search: 'new' })
    newer.resolve({ items: [detail('new')], total: 1, limit: 50, offset: 0 })
    await second
    older.resolve({ items: [detail('old')], total: 1, limit: 50, offset: 0 })
    await first

    expect(useScriptsHub.getState().snippets.map((item) => item.id)).toEqual(['new'])
    expect(useScriptsHub.getState().query.search).toBe('new')
  })

  it('clears the loading state when a pending detail selection is cancelled', async () => {
    useScriptsHub.setState({ selectedId: 'a', detail: detail('a'), detailLoading: true })
    await useScriptsHub.getState().select(null)
    expect(useScriptsHub.getState().selectedId).toBeNull()
    expect(useScriptsHub.getState().detail).toBeNull()
    expect(useScriptsHub.getState().detailLoading).toBe(false)
  })

  it('does not let a late save replace the detail of a newly selected snippet', async () => {
    const reading = deferred<ReturnType<typeof detail>>()
    const saving = deferred<ReturnType<typeof detail>>()
    useScriptsHub.setState({ selectedId: 'a', detail: detail('a') })
    vi.mocked(scriptshubApi.getSnippet).mockReturnValueOnce(reading.promise)
    vi.mocked(scriptshubApi.saveSnippet).mockReturnValueOnce(saving.promise)
    vi.mocked(scriptshubApi.listSnippets).mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 })
    vi.mocked(scriptshubApi.overview).mockResolvedValue({ folders: [], tags: [], counts: { snippets: 0, favorites: 0, pinned: 0, deprecated: 0, published: 0, trash: 0 } })

    const selection = useScriptsHub.getState().select('b')
    const save = useScriptsHub.getState().save('a', {
      title: 'a', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [], files: [],
    })
    reading.resolve(detail('b'))
    await selection
    saving.resolve(detail('a'))
    await save

    expect(useScriptsHub.getState().selectedId).toBe('b')
    expect(useScriptsHub.getState().detail?.id).toBe('b')
  })
})
