import type { PasswordGroup } from './types'

/** Maximum nesting depth shared by the tree UI and the worker validation. */
export const MAX_GROUP_DEPTH = 7

export interface GroupOption {
  id: string
  name: string
  parentId: string
  depth: number
}

function groupOrder(a: PasswordGroup, b: PasswordGroup): number {
  return a.sort !== b.sort ? a.sort - b.sort : a.name.localeCompare(b.name)
}

/** True when `childId` equals or sits below `parentId`; guards reparenting against cycles. */
export function isDescendant(groups: PasswordGroup[], parentId: string, childId: string): boolean {
  if (parentId === childId) return true
  const groupMap = new Map(groups.map((group) => [group.id, group]))
  let current = groupMap.get(childId)
  const seen = new Set<string>()
  while (current && current.parentId) {
    if (seen.has(current.id)) return false
    seen.add(current.id)
    if (current.parentId === parentId) return true
    current = groupMap.get(current.parentId)
  }
  return false
}

/** 1-based depth of a group in the flat list; 0 when the id is unknown. */
export function groupDepth(groups: PasswordGroup[], groupId: string): number {
  const byId = new Map(groups.map((group) => [group.id, group]))
  let depth = 1
  let cursor = byId.get(groupId)
  const seen = new Set<string>()
  while (cursor?.parentId) {
    if (seen.has(cursor.id)) break
    seen.add(cursor.id)
    depth += 1
    cursor = byId.get(cursor.parentId)
  }
  return byId.has(groupId) ? depth : 0
}

/** Height of the subtree rooted at `groupId`, counted in levels; a leaf is 1. */
export function subtreeHeight(groups: PasswordGroup[], groupId: string): number {
  const children = groups.filter((group) => group.parentId === groupId)
  if (children.length === 0) return 1
  return 1 + Math.max(...children.map((child) => subtreeHeight(groups, child.id)))
}

/**
 * Flattens the group list in tree order with a 1-based depth, so a native `<select>` can show the
 * hierarchy with indentation while staying keyboard and screen-reader friendly. `excludeRootId`
 * removes that group and everything below it (used when choosing a new parent for a group).
 */
export function flattenGroupOptions(
  groups: PasswordGroup[],
  excludeRootId?: string,
): GroupOption[] {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const children = new Map<string, PasswordGroup[]>()
  const roots: PasswordGroup[] = []
  for (const group of [...groups].sort(groupOrder)) {
    if (group.parentId && byId.has(group.parentId) && group.parentId !== group.id) {
      const list = children.get(group.parentId)
      if (list) list.push(group)
      else children.set(group.parentId, [group])
    } else {
      roots.push(group)
    }
  }

  const options: GroupOption[] = []
  const visited = new Set<string>()
  const visit = (group: PasswordGroup, depth: number) => {
    if (visited.has(group.id) || group.id === excludeRootId) return
    visited.add(group.id)
    options.push({ id: group.id, name: group.name, parentId: group.parentId, depth })
    for (const child of children.get(group.id) ?? []) visit(child, depth + 1)
  }
  for (const root of roots) visit(root, 1)
  // Rows whose parent chain formed a cycle are still reachable in the picker, at the root level.
  for (const group of groups) visit(group, 1)
  return options
}