/** QuickAdd payload construction and tree ordering helpers. */
import { QUICKADD_APP, QUICKADD_KIND, QUICKADD_VERSION } from './quickadd-schema'
import type { QuickAddChoice, QuickAddSettings, QuickAddPayload } from './quickadd-schema'


export function buildQuickAddPayload(
  settings: QuickAddSettings,
  choices: QuickAddChoice[],
): QuickAddPayload {
  return {
    app: QUICKADD_APP,
    kind: QUICKADD_KIND,
    version: QUICKADD_VERSION,
    exportedAt: Date.now(),
    settings: structuredClone(settings),
    choices: structuredClone(choices),
  }
}

export function childrenOf(choices: QuickAddChoice[], parentId: string | null): QuickAddChoice[] {
  return choices.filter((choice) => choice.parentId === (parentId ?? null))
}

/** Ids reachable from `id` through group children, so deleting a group can ask about its contents. */
export function descendantIds(choices: QuickAddChoice[], id: string): Set<string> {
  const found = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const current = stack.pop() as string
    for (const choice of choices) {
      if (choice.parentId === current && !found.has(choice.id)) {
        found.add(choice.id)
        stack.push(choice.id)
      }
    }
  }
  return found
}

/**
 * Put a choice among a parent's children at `index`, then renumber that parent's children from 0.
 * A caller passes an index measured against the list WITHOUT the moved entry, which is what a
 * drag-and-drop or an up/down button reports. Null when the request cannot be honoured: an unknown
 * id, a parent that is not a group, or a move that would put a group inside itself.
 */
export function placeChoice(
  choices: readonly QuickAddChoice[],
  id: string,
  parentId: string | null,
  index: number,
): QuickAddChoice[] | null {
  const moving = choices.find((choice) => choice.id === id)
  if (!moving) return null
  const parent = parentId ? choices.find((choice) => choice.id === parentId) : null
  if (parentId && (!parent || parent.type !== 'group' || parentId === id)) return null
  if (parentId && descendantIds([...choices], id).has(parentId)) return null
  const siblings = choices
    .filter((choice) => (choice.parentId ?? null) === (parentId ?? null) && choice.id !== id)
    .sort((a, b) => a.position - b.position)
  const clamped = Math.max(0, Math.min(Math.trunc(index), siblings.length))
  const ordered = [...siblings.slice(0, clamped), { ...moving, parentId: parentId ?? null }, ...siblings.slice(clamped)]
  const positions = new Map(ordered.map((choice, indexAt) => [choice.id, indexAt]))
  return choices.map((choice) => {
    const position = positions.get(choice.id)
    if (position === undefined) return choice
    return { ...choice, position, parentId: choice.id === id ? (parentId ?? null) : choice.parentId }
  })
}

/** Choices in tree order: each root followed by its group's children. */
export function flattenChoices(choices: readonly QuickAddChoice[]): QuickAddChoice[] {
  const sorted = choices.toSorted((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  const out: QuickAddChoice[] = []
  const visit = (parentId: string | null): void => {
    for (const choice of sorted) {
      if ((choice.parentId ?? null) !== parentId) continue
      out.push(choice)
      if (choice.type === 'group') visit(choice.id)
    }
  }
  visit(null)
  return out
}
