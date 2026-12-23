import { describe, expect, it } from 'vitest'
import { compareDirectories, normalizePath } from '../src/shared/tools/compare/directory'
import { DirManifestSchema } from '../src/shared/tools/compare/schemas'
import type { DirManifest } from '../src/shared/tools/compare/types'

const manifest = (root: string, entries: Array<[string, string, number]>): DirManifest => ({
  root,
  entries: entries.map(([path, sha256, size]) => ({ path, sha256, size })),
})

describe('normalizePath', () => {
  it('folds backslashes, repeated slashes and dot segments', () => {
    expect(normalizePath('a\\b//c/./d')).toBe('a/b/c/d')
    expect(normalizePath('/a/b/')).toBe('a/b')
  })
})

describe('compareDirectories', () => {
  it('puts every path in one of the four buckets', () => {
    const left = manifest('left', [
      ['same.txt', 'h1', 10],
      ['changed.txt', 'h2', 10],
      ['left-only.txt', 'h3', 5],
      ['src/index.ts', 'h4', 20],
    ])
    const right = manifest('right', [
      ['same.txt', 'h1', 10],
      ['changed.txt', 'h9', 11],
      ['right-only.txt', 'h5', 7],
      ['src/index.ts', 'h4', 20],
    ])
    const result = compareDirectories(left, right)
    expect(result.counts).toEqual({ same: 2, different: 1, leftOnly: 1, rightOnly: 1 })
    expect(result.rows.find((row) => row.path === 'changed.txt')?.status).toBe('different')
    expect(result.rows.find((row) => row.path === 'left-only.txt')?.right).toBeNull()
  })

  it('builds one tree with directories first', () => {
    const left = manifest('left', [['src/a.ts', 'a', 1], ['README.md', 'r', 1]])
    const right = manifest('right', [['src/b.ts', 'b', 1], ['README.md', 'r', 1]])
    const result = compareDirectories(left, right)
    expect(result.tree.map((node) => node.name)).toEqual(['src', 'README.md'])
    const src = result.tree[0]!
    expect(src.isFile).toBe(false)
    expect(src.children.map((node) => node.name)).toEqual(['a.ts', 'b.ts'])
    expect(src.counts).toEqual({ same: 0, different: 0, leftOnly: 1, rightOnly: 1 })
    expect(src.status).toBe('different')
  })

  it('keeps a folder that only one side has out of the same bucket', () => {
    const result = compareDirectories(manifest('l', [['only/file.txt', 'x', 1]]), manifest('r', []))
    expect(result.counts.leftOnly).toBe(1)
    expect(result.tree[0]!.status).toBe('different')
    expect(result.tree[0]!.counts.leftOnly).toBe(1)
  })

  it('answers empty for two empty folders', () => {
    const result = compareDirectories(manifest('l', []), manifest('r', []))
    expect(result.rows).toHaveLength(0)
    expect(result.tree).toHaveLength(0)
  })
})


describe('empty folders and manifest validation (T-11)', () => {
  it('keeps an empty folder explicit on both sides and one-sided', () => {
    const left: DirManifest = { root: 'l', entries: [{ path: 'empty', size: 0, sha256: '', isDir: true }, { path: 'shared', size: 0, sha256: '', isDir: true }] }
    const right: DirManifest = { root: 'r', entries: [{ path: 'shared', size: 0, sha256: '', isDir: true }] }
    const result = compareDirectories(left, right)
    expect(result.rows.find((row) => row.path === 'empty')?.status).toBe('left_only')
    expect(result.rows.find((row) => row.path === 'shared')?.status).toBe('same')
    expect(result.tree.find((node) => node.name === 'empty')).toMatchObject({ isFile: false, status: 'left_only' })
    expect(result.tree.find((node) => node.name === 'shared')).toMatchObject({ isFile: false, status: 'same' })
  })

  it('rejects manifests over 4000 entries, duplicate paths, traversal, long paths and negative sizes', () => {
    const entry = (path: string) => ({ path, size: 1, sha256: 'a'.repeat(64) })
    expect(DirManifestSchema.safeParse({ root: 'r', entries: Array.from({ length: 4000 }, (_, index) => entry(`f${index}.txt`)) }).success).toBe(true)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: Array.from({ length: 4001 }, (_, index) => entry(`f${index}.txt`)) }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('a.txt'), entry('a.txt')] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('/abs.txt')] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('a\\b.txt')] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('../escape.txt')] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('a/../b.txt')] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry(`${'a/'.repeat(600)}x.txt`)] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [{ path: 'a.txt', size: -1, sha256: 'a' }] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [{ path: 'a.txt', size: 1, sha256: 'not-a-hash' }] }).success).toBe(false)
    expect(DirManifestSchema.safeParse({ root: 'r', entries: [entry('a.txt')], truncated: true, skipped: [{ path: 'big.bin', size: 99, reason: 'too-large' }] }).success).toBe(true)
  })
})
