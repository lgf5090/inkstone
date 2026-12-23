import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_KEY = 'inkstone.development.database.task-templates'
export const MAX_TASK_TEMPLATES = 20
export const TASK_TEMPLATE_NAME_MAX = 80

export interface TaskTemplate {
  id: string
  name: string
  sql: string
  connectionId: string
  createdAt: number
}

function sanitize(value: unknown): TaskTemplate[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const record = entry as Record<string, unknown>
    if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.sql !== 'string') return []
    const name = record.name.trim().slice(0, TASK_TEMPLATE_NAME_MAX)
    const sql = record.sql.trim()
    if (!name || !sql) return []
    return [{
      id: record.id.slice(0, 80),
      name,
      sql,
      connectionId: typeof record.connectionId === 'string' ? record.connectionId.slice(0, 200) : '',
      createdAt: typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    }]
  }).slice(0, MAX_TASK_TEMPLATES)
}

export function readTaskTemplates(): TaskTemplate[] {
  return sanitize(readJsonPreference<unknown>(STORAGE_KEY, []))
}

export function saveTaskTemplate(name: string, sql: string, connectionId: string): TaskTemplate[] {
  const trimmedName = name.trim().slice(0, TASK_TEMPLATE_NAME_MAX)
  const trimmedSql = sql.trim()
  if (!trimmedName || !trimmedSql) return readTaskTemplates()
  const entry: TaskTemplate = {
    id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: trimmedName,
    sql: trimmedSql,
    connectionId,
    createdAt: Date.now(),
  }
  const next = [entry, ...readTaskTemplates().filter((item) => !(item.name === entry.name && item.sql === entry.sql))].slice(0, MAX_TASK_TEMPLATES)
  writeJsonPreference(STORAGE_KEY, next)
  return next
}

export function removeTaskTemplate(id: string): TaskTemplate[] {
  const next = readTaskTemplates().filter((item) => item.id !== id)
  writeJsonPreference(STORAGE_KEY, next)
  return next
}