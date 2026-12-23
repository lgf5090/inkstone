import type { DiagramPosition, DiagramPositions } from './diagram'
import { readTextPreference, writeTextPreference } from './preferences'

export interface DiagramLayoutStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORAGE_PREFIX = 'inkstone.development.database.diagram.v1'

const GROUPS_STORAGE_PREFIX = `${STORAGE_PREFIX}.groups`

export interface DiagramGroup {
  id: string
  name: string
  nodeIds: string[]
}

const MAX_DIAGRAM_GROUPS = 50
const MAX_DIAGRAM_GROUP_NAME = 80
const MAX_DIAGRAM_GROUP_NODES = 200

function sanitizeGroup(raw: unknown): DiagramGroup | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { id, name, nodeIds } = raw as { id?: unknown; name?: unknown; nodeIds?: unknown }
  if (typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !name.trim()) return null
  if (!Array.isArray(nodeIds)) return null
  const unique = [...new Set(nodeIds.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))]
    .slice(0, MAX_DIAGRAM_GROUP_NODES)
  if (unique.length === 0) return null
  return {
    id: id.trim().slice(0, 120),
    name: name.trim().slice(0, MAX_DIAGRAM_GROUP_NAME),
    nodeIds: unique,
  }
}

export function groupsLayoutStorageKey(connectionKey: string): string {
  return `${GROUPS_STORAGE_PREFIX}.${sanitizeConnectionKey(connectionKey)}`
}

export function loadDiagramGroups(
  connectionKey: string,
  storage?: DiagramLayoutStore,
): DiagramGroup[] {
  const target = storage ?? defaultStorage()
  if (!target) return []
  try {
    const raw = target.getItem(groupsLayoutStorageKey(connectionKey))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const groups: DiagramGroup[] = []
    for (const entry of parsed) {
      if (groups.length >= MAX_DIAGRAM_GROUPS) break
      const group = sanitizeGroup(entry)
      if (group && !groups.some((existing) => existing.id === group.id)) groups.push(group)
    }
    return groups
  } catch (error) {
    console.warn('[inkstone] Development database diagram groups could not be read:', error)
    return []
  }
}

export function saveDiagramGroups(
  connectionKey: string,
  groups: readonly DiagramGroup[],
  storage?: DiagramLayoutStore,
): void {
  const target = storage ?? defaultStorage()
  if (!target) return
  try {
    const cleaned: DiagramGroup[] = []
    for (const entry of groups) {
      if (cleaned.length >= MAX_DIAGRAM_GROUPS) break
      const group = sanitizeGroup(entry)
      if (group && !cleaned.some((existing) => existing.id === group.id)) cleaned.push(group)
    }
    target.setItem(groupsLayoutStorageKey(connectionKey), JSON.stringify(cleaned))
  } catch (error) {
    console.warn('[inkstone] Development database diagram groups could not be saved:', error)
  }
}

const CONNECTION_KEY_MAX_LENGTH = 120

const FALLBACK_CONNECTION_KEY = 'default'

export const MAX_DIAGRAM_POSITIONS = 500

function defaultStorage(): DiagramLayoutStore | null {
  if (typeof localStorage === 'undefined') return null
  return {
    getItem: readTextPreference,
    setItem: writeTextPreference,
  }
}

function sanitizeConnectionKey(connectionKey: string): string {
  const sanitized = connectionKey
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, '_')
    .slice(0, CONNECTION_KEY_MAX_LENGTH)
  return sanitized || FALLBACK_CONNECTION_KEY
}

export function diagramLayoutStorageKey(connectionKey: string): string {
  return `${STORAGE_PREFIX}.${sanitizeConnectionKey(connectionKey)}`
}

function readPosition(value: unknown): DiagramPosition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { x, y } = value as { x?: unknown; y?: unknown }
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null
  }
  return { x, y }
}

function collectPositions(source: object): DiagramPositions {
  const positions: DiagramPositions = {}
  let count = 0
  for (const [name, value] of Object.entries(source)) {
    if (count >= MAX_DIAGRAM_POSITIONS) break
    if (name === '__proto__') continue
    const position = readPosition(value)
    if (!position) continue
    positions[name] = position
    count += 1
  }
  return positions
}

export function loadDiagramPositions(
  connectionKey: string,
  storage?: DiagramLayoutStore,
): DiagramPositions {
  const target = storage ?? defaultStorage()
  if (!target) return {}
  try {
    const raw = target.getItem(diagramLayoutStorageKey(connectionKey))
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return collectPositions(parsed)
  } catch (error) {
    console.warn('[inkstone] Development database diagram positions could not be read:', error)
    return {}
  }
}

export function saveDiagramPositions(
  connectionKey: string,
  positions: DiagramPositions,
  storage?: DiagramLayoutStore,
): void {
  const target = storage ?? defaultStorage()
  if (!target) return
  try {
    target.setItem(
      diagramLayoutStorageKey(connectionKey),
      JSON.stringify(collectPositions(positions)),
    )
  } catch (error) {
    console.warn('[inkstone] Development database diagram positions could not be saved:', error)
  }
}

export function pruneDiagramPositions(
  positions: DiagramPositions,
  tableNames: readonly string[],
): DiagramPositions {
  const keep = new Set(tableNames)
  const pruned: DiagramPositions = {}
  for (const [name, position] of Object.entries(positions)) {
    if (name === '__proto__' || !keep.has(name)) continue
    pruned[name] = position
  }
  return pruned
}