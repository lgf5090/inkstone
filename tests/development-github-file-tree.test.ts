import { describe, expect, it } from 'vitest'
import { buildGithubFileTree, isImageFilename, languageFromFilename } from '../src/client/features/development/github/lib/file-tree'

describe('GitHub file tree', () => {
  it('builds sorted nested directories from flat blob entries', () => {
    const nodes = buildGithubFileTree([
      { path: 'zeta.ts', type: 'blob', size: 10, sha: '1' },
      { path: 'src/utils/a.ts', type: 'blob', size: 20, sha: '2' },
      { path: 'src/app.tsx', type: 'blob', size: 30, sha: '3' },
      { path: 'src/empty', type: 'tree', size: null, sha: '4' },
      { path: 'README.md', type: 'blob', size: 40, sha: '5' },
      { path: 'src/app.tsx', type: 'blob', size: 30, sha: 'duplicate' },
    ])
    expect(nodes.map((node) => `${node.type}:${node.name}`)).toEqual(['dir:src', 'file:README.md', 'file:zeta.ts'])
    const src = nodes[0]!
    expect(src.children.map((node) => node.name)).toEqual(['utils', 'app.tsx'])
    expect(src.children[0]!.children.map((node) => node.name)).toEqual(['a.ts'])
    expect(src.children[1]!.size).toBe(30)
  })

  it('detects image files and Prism language aliases', () => {
    expect(isImageFilename('logo.PNG')).toBe(true)
    expect(isImageFilename('src/icon.svg')).toBe(true)
    expect(isImageFilename('notes.txt')).toBe(false)
    expect(languageFromFilename('main.ts')).toBe('ts')
    expect(languageFromFilename('Dockerfile')).toBe('dockerfile')
    expect(languageFromFilename('LICENSE')).toBeNull()
  })
})