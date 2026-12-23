import type { PasswordGroup } from '@shared/tools/password/types'

export interface GroupOption {
  id: string
  name: string
  parentId: string
  depth: number
}

function groupOrder(a: PasswordGroup, b: PasswordGroup): number {
  return a.sort !== b.sort ? a.sort - b.sort : a.name.localeCompare(b.name)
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