import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchRepositoryFile, fetchRepositoryTree } from '../src/worker/development/github/github-files'

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json', etag: `"etag-${Math.random()}"` },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GitHub repository files', () => {
  it('normalizes a tree and strips a requested subdirectory prefix', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      truncated: false,
      tree: [
        { path: 'src', type: 'tree', sha: 'a' },
        { path: 'src/app.ts', type: 'blob', size: 12, sha: 'b' },
        { path: 'src/nested', type: 'tree', sha: 'c' },
        { path: 'src/nested/bad..path', type: 'blob', size: 101, sha: 'd' },
        { path: 'README.md', type: 'blob', size: 20, sha: 'e' },
        { path: '../escape', type: 'blob', size: 1, sha: 'f' },
        { path: 'broken', type: 'unknown', sha: 'g' },
      ],
    })))
    const tree = await fetchRepositoryTree('octo/demo', 'main', 'src', null)
    expect(tree).toMatchObject({ ref: 'main', truncated: false, total: 3 })
    expect(tree.entries.map((entry) => entry.path)).toEqual(['app.ts', 'nested', 'nested/bad..path'])
  })

  it('rejects traversal and malformed repository paths before calling GitHub', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchRepositoryTree('octo/demo', 'main', '../secret', null)).rejects.toThrow('Invalid repository path')
    await expect(fetchRepositoryFile('octo/demo', 'main', 'a//b', null)).rejects.toThrow('Invalid repository path')
    await expect(fetchRepositoryFile('invalid', 'main', 'a.txt', null)).rejects.toThrow('owner/name')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('decodes UTF-8 text files and rejects directories', async () => {
    const content = Buffer.from('你好, Inkstone').toString('base64')
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      if (String(input).includes('/contents/docs')) {
        return jsonResponse({ type: 'file', name: 'readme.md', path: 'docs/readme.md', sha: 'abc', size: 16, content, html_url: 'https://github.com/octo/demo/blob/main/docs/readme.md', download_url: 'https://raw.githubusercontent.com/octo/demo/main/docs/readme.md' })
      }
      return jsonResponse([{ type: 'file', name: 'a.txt' }])
    }))
    const file = await fetchRepositoryFile('octo/demo', 'main', 'docs/readme.md', null)
    expect(file).toMatchObject({ path: 'docs/readme.md', name: 'readme.md', encoding: 'utf8', content: '你好, Inkstone' })
    await expect(fetchRepositoryFile('octo/demo', 'main', 'src', null)).rejects.toThrow('directory')
  })

  it('classifies binary and oversized files without returning content', async () => {
    const binary = Buffer.from([0, 1, 2, 3]).toString('base64')
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      if (String(input).includes('/contents/image.png')) {
        return jsonResponse({ type: 'file', name: 'image.png', path: 'image.png', sha: '1', size: 4, content: binary })
      }
      return jsonResponse({ type: 'file', name: 'large.txt', path: 'large.txt', sha: '2', size: 300_000, content: '' })
    }))
    const binaryFile = await fetchRepositoryFile('octo/demo', 'main', 'image.png', null)
    expect(binaryFile).toMatchObject({ encoding: 'binary', content: null })
    const largeFile = await fetchRepositoryFile('octo/demo', 'main', 'large.txt', null)
    expect(largeFile).toMatchObject({ encoding: 'too_large', content: null, size: 300_000 })
  })
})