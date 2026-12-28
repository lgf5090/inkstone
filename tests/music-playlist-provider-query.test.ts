import { afterEach, describe, expect, it, vi } from 'vitest'
import { musicApi } from '../src/client/features/music/api'

describe("musicApi.playlist remote provider query", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("sends source=qq alongside provider=qq so providerFor selects the QQ provider", async () => {
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => new Response(JSON.stringify({ playlist: { id: "123", name: "QQ List" }, tracks: [], items: [], total: 0, page: 1, limit: 100, hasMore: false }), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)
    await musicApi.playlist("123", "qq", 1, 100)
    const requestedUrl = new URL(String(fetchMock.mock.calls[0]![0]), "http://localhost")
    expect(requestedUrl.searchParams.get("provider")).toBe("qq")
    expect(requestedUrl.searchParams.get("source")).toBe("qq")
  })

  it("does not send source=local for local library playlists", async () => {
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL) => new Response(JSON.stringify({ playlist: { id: "local-1", name: "Local" }, tracks: [], items: [], total: 0, page: 1, limit: 100, hasMore: false }), { status: 200, headers: { "content-type": "application/json" } }))
    vi.stubGlobal("fetch", fetchMock)
    await musicApi.playlist("local-1", "local", 1, 100)
    const requestedUrl = new URL(String(fetchMock.mock.calls[0]![0]), "http://localhost")
    expect(requestedUrl.searchParams.get("provider")).toBe("local")
    expect(requestedUrl.searchParams.get("source")).toBeNull()
  })
})
