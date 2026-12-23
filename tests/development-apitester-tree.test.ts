// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  canMove,
  childrenOf,
  childrenIndex,
  indexedChildren,
  collectionMatches,
  duplicateSubtree,
  filterByTag,
  filterFavorites,
  reordered,
  subtreeIds,
  tagCounts,
} from '../src/client/features/development/api-tester/lib/tree'
import type { CollectionNode, TagNode } from '../src/shared/development/api-tester/types'

function node(id: string, parentId: string | null, type: 'folder' | 'request' = 'request', extra: Partial<CollectionNode> = {}): CollectionNode {
  return { id, parentId, type, name: id, order: 0, tags: [], updatedAt: 0, ...extra }
}

const NODES = [node('folder', null, 'folder'), node('a', 'folder'), node('b', 'folder'), node('c', null)]

describe('API Tester collection tree', () => {
  it('keeps a favorite and the folders above it, and asks to reveal them', () => {
    const nodes = [
      node('outer', null, 'folder'),
      node('inner', 'outer', 'folder'),
      node('pinned', 'inner', 'request', { favorite: true }),
      node('plain', 'inner', 'request'),
    ]
    const result = filterFavorites(nodes)
    expect(result.visibleNodes.map((entry) => entry.id)).toEqual(['outer', 'inner', 'pinned'])
    expect([...result.autoExpandIds].sort()).toEqual(['inner', 'outer'])
  })

  it('builds one parentId index with sorted children', () => {
    const index = childrenIndex([
      node('second', 'folder', 'request', { order: 2 }),
      node('root', null, 'folder', { order: 1 }),
      node('first', 'folder', 'request', { order: 1 }),
    ])
    expect(indexedChildren(index, 'folder').map((entry) => entry.id)).toEqual(['first', 'second'])
    expect(indexedChildren(index, null).map((entry) => entry.id)).toEqual(['root'])
    expect(indexedChildren(index, 'missing')).toEqual([])
  })

  it('finds children, subtrees and blocks moves into descendants', () => {
    expect(childrenOf(NODES, 'folder').map((entry) => entry.id)).toEqual(['a', 'b'])
    expect([...subtreeIds(NODES, 'folder')].sort()).toEqual(['a', 'b', 'folder'])
    expect(canMove(NODES, 'folder', 'a')).toBe(false)
    expect(canMove(NODES, 'a', 'folder')).toBe(true)
    expect(canMove(NODES, 'a', null)).toBe(true)
  })

  it('duplicates a subtree with fresh ids and a root suffix', () => {
    const copies = duplicateSubtree(NODES, 'folder', 'copy')
    expect(copies.map((entry) => entry.name)).toEqual(['folder copy', 'a', 'b'])
    const ids = new Set(copies.map((entry) => entry.id))
    expect(ids.size).toBe(3)
    expect(copies[1]?.parentId).toBe(copies[0]?.id)
    expect(copies[2]?.parentId).toBe(copies[0]?.id)
  })

  it('places a duplicated subtree after its siblings with dense orders', () => {
    const nodes = [
      node('folder', null, 'folder', { order: 1 }),
      node('one', 'folder', 'request', { order: 1 }),
      node('two', 'folder', 'request', { order: 2 }),
      node('last', null, 'request', { order: 2 }),
    ]
    const copies = duplicateSubtree(nodes, 'folder', 'copy')
    const [rootCopy, firstChild, secondChild] = copies
    expect(rootCopy?.order).toBe(3)
    expect(firstChild?.order).toBe(1)
    expect(secondChild?.order).toBe(2)
  })

  it('reorders only the named siblings', () => {
    const next = reordered(NODES, 'folder', ['b', 'a'])
    expect(next.find((entry) => entry.id === 'b')?.order).toBe(1)
    expect(next.find((entry) => entry.id === 'a')?.order).toBe(2)
    expect(next.find((entry) => entry.id === 'c')?.order).toBe(0)
  })

  it('keeps ancestors in search and tag filters', () => {
    expect([...collectionMatches(NODES, 'A')].sort()).toEqual(['a', 'folder'])
    const tagged = [
      node('folder', null, 'folder'),
      node('a', 'folder', 'request', { tags: ['t'] }),
      node('b', 'folder'),
    ]
    const filtered = filterByTag(tagged, 't')
    expect(filtered.visibleNodes.map((entry) => entry.id).sort()).toEqual(['a', 'folder'])
    expect([...filtered.autoExpandIds]).toEqual(['folder'])
  })

  it('counts descendant tags', () => {
    const tags: TagNode[] = [
      { id: 'root', name: 'Root', parentId: null, color: 'blue', sortOrder: 0, createdAt: 0 },
      { id: 'child', name: 'Child', parentId: 'root', color: 'blue', sortOrder: 0, createdAt: 0 },
    ]
    const nodes = [node('a', null, 'request', { tags: ['child'] }), node('b', null, 'request', { tags: ['root'] })]
    const counts = tagCounts(tags, nodes)
    expect(counts.get('child')).toBe(1)
    expect(counts.get('root')).toBe(2)
  })
})
