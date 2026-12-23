import { describe, expect, it } from 'vitest'
import { diagramLayoutStorageKey, groupsLayoutStorageKey, loadDiagramGroups, loadDiagramPositions, saveDiagramGroups, saveDiagramPositions } from './diagram-layout'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    entries: () => Object.fromEntries(data),
  }
}

describe('diagram groups persistence', () => {
  it('round-trips sanitized groups per connection', () => {
    const storage = memoryStorage()
    saveDiagramGroups('conn/a', [
      { id: 'g1', name: ' Core ', nodeIds: ['users', 'users', ''] },
      { id: 'g2', name: '', nodeIds: ['orders'] },
      { id: 'g3', name: 'Empty', nodeIds: [] },
    ], storage)
    expect(storage.entries()[groupsLayoutStorageKey('conn/a')]).toBeTruthy()
    expect(loadDiagramGroups('conn/a', storage)).toEqual([
      { id: 'g1', name: 'Core', nodeIds: ['users'] },
    ])
    expect(loadDiagramGroups('other', storage)).toEqual([])
  })

  it('ignores malformed groups payloads without throwing', () => {
    const storage = memoryStorage({ [groupsLayoutStorageKey('c')]: '{broken' })
    expect(loadDiagramGroups('c', storage)).toEqual([])
  })

  it('keeps existing position storage and group storage separate', () => {
    const storage = memoryStorage()
    saveDiagramPositions('c1', { users: { x: 10, y: 20 } }, storage)
    saveDiagramGroups('c1', [{ id: 'g1', name: 'A', nodeIds: ['users'] }], storage)
    expect(diagramLayoutStorageKey('c1')).not.toBe(groupsLayoutStorageKey('c1'))
    expect(loadDiagramPositions('c1', storage)).toEqual({ users: { x: 10, y: 20 } })
    expect(loadDiagramGroups('c1', storage)).toEqual([{ id: 'g1', name: 'A', nodeIds: ['users'] }])
  })
})