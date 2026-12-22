/** Derived card status helpers for select properties marked done/todo/doing. */
import type { ProjectCard, ProjectProperty, ProjectPropertyOption } from './model'

export function isProjectCardDone(card: ProjectCard, properties: readonly ProjectProperty[]): boolean {
  for (const property of properties) {
    if (property.type !== 'select') continue
    const raw = card.values[property.id]
    const option = property.options.find((entry) => entry.id === raw)
    if (option?.category === 'done') return true
  }
  return false
}

export function projectDoneOption(properties: readonly ProjectProperty[]): { property: ProjectProperty, option: ProjectPropertyOption } | null {
  for (const property of properties) {
    if (property.type !== 'select') continue
    const option = property.options.find((entry) => entry.category === 'done')
    if (option) return { property, option }
  }
  return null
}

export function projectOpenOption(property: ProjectProperty, doneOptionId: string): ProjectPropertyOption | null {
  const open = property.options.filter((entry) => entry.id !== doneOptionId && entry.category !== 'done')
  return open.find((entry) => entry.category === 'todo') ?? open.find((entry) => entry.category === 'doing') ?? open[0] ?? null
}

export function projectDonePatch(
  properties: readonly ProjectProperty[],
  done: boolean,
): Record<string, string | null> | null {
  const target = projectDoneOption(properties)
  if (!target) return null
  const open = projectOpenOption(target.property, target.option.id)
  return { [target.property.id]: done ? target.option.id : (open?.id ?? null) }
}

export function projectCanMarkDone(properties: readonly ProjectProperty[]): boolean {
  return projectDoneOption(properties) !== null
}
