import type { D1Database } from '@cloudflare/workers-types'
import type { IconExportFormat, IconExportPreset, IconJobOptions } from '@shared/development/icons/types'
import { newId } from '../../lib/id'

interface PresetRow {
  id: string
  name: string
  format: string
  options_json: string
  framework: string | null
  created_at: number
  updated_at: number
}

function presetFromRow(row: PresetRow): IconExportPreset {
  let options: IconJobOptions | null = null
  try {
    const parsed: unknown = JSON.parse(row.options_json || '{}')
    options = parsed && typeof parsed === 'object' && Object.keys(parsed).length ? parsed as IconJobOptions : null
  } catch {
    options = null
  }
  return {
    id: row.id,
    name: row.name,
    format: row.format as IconExportFormat,
    options,
    framework: row.framework,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listExportPresets(db: D1Database, userId: string): Promise<IconExportPreset[]> {
  const { results } = await db.prepare(
    `SELECT id, name, format, options_json, framework, created_at, updated_at
       FROM development_icons_export_presets WHERE user_id = ?1 ORDER BY updated_at DESC, id DESC LIMIT 100`,
  ).bind(userId).all<PresetRow>()
  return (results ?? []).map(presetFromRow)
}

export async function createExportPreset(
  db: D1Database,
  userId: string,
  input: { name: string; format: IconExportFormat; options?: IconJobOptions; framework?: string },
): Promise<IconExportPreset> {
  const id = newId()
  const now = Date.now()
  const optionsJson = input.options ? JSON.stringify(input.options) : '{}'
  await db.prepare(
    `INSERT INTO development_icons_export_presets (user_id, id, name, format, options_json, framework, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
  ).bind(userId, id, input.name.trim().slice(0, 80), input.format, optionsJson, input.framework ?? null, now).run()
  return {
    id,
    name: input.name.trim().slice(0, 80),
    format: input.format,
    options: input.options ?? null,
    framework: input.framework ?? null,
    createdAt: now,
    updatedAt: now,
  }
}

export async function deleteExportPreset(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare(`DELETE FROM development_icons_export_presets WHERE user_id = ?1 AND id = ?2`).bind(userId, id).run()
}