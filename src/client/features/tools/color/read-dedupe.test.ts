// @vitest-environment jsdom
/**
 * Two panels asking for the same list in the same frame should open one request, not two.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { colorApi } from './api'
import { useColorStudioStore } from './store'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    colorApi: {
      ...actual.colorApi,
      listFavorites: vi.fn().mockResolvedValue([]),
      listPalettes: vi.fn().mockResolvedValue([]),
      listHistory: vi.fn().mockResolvedValue([]),
    },
  }
})

const listFavorites = vi.mocked(colorApi.listFavorites)

beforeEach(() => {
  vi.clearAllMocks()
  useColorStudioStore.setState({ favorites: [], isLoadingFavorites: false, favoritesLoadFailed: false })
})

describe('shared reads', () => {
  it('lets a second caller wait on the read already in flight instead of opening another request', async () => {
    let resolve!: (rows: never[]) => void
    listFavorites.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r as never
      }),
    )

    const first = useColorStudioStore.getState().fetchFavorites()
    const second = useColorStudioStore.getState().fetchFavorites()

    expect(listFavorites).toHaveBeenCalledTimes(1)
    resolve([])
    await Promise.all([first, second])
    expect(useColorStudioStore.getState().isLoadingFavorites).toBe(false)
  })

  it('reads again once the shared request has settled', async () => {
    await useColorStudioStore.getState().fetchFavorites()
    await useColorStudioStore.getState().fetchFavorites()

    expect(listFavorites).toHaveBeenCalledTimes(2)
  })
})