import {
  normalizeImgbedTagColor,
  type ImgbedTag,
  type ImgbedTagColor,
} from '@shared/imgbed/model'

const TAG_QUERY_CHUNK_SIZE = 90

interface TagRow {
  name: string
  color: string
  created_at: number
  updated_at: number
}

function rowToTag(row: TagRow): ImgbedTag {
  const color = normalizeImgbedTagColor(row.color)
  if (!color) throw new Error('invalid_imgbed_tag_color')
  return {
    name: row.name,
    color,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listTagColors(
  db: D1Database,
  names: readonly string[],
): Promise<Record<string, ImgbedTagColor>> {
  const unique = [...new Set(names)]
  const colors = new Map<string, ImgbedTagColor>()
  for (let offset = 0; offset < unique.length; offset += TAG_QUERY_CHUNK_SIZE) {
    const chunk = unique.slice(offset, offset + TAG_QUERY_CHUNK_SIZE)
    const placeholders = chunk.map((_, index) => `?${index + 1}`).join(',')
    const { results } = await db.prepare(
      `SELECT name, color, created_at, updated_at FROM imgbed_tags WHERE name IN (${placeholders}) ORDER BY name`,
    ).bind(...chunk).all<TagRow>()
    for (const row of results ?? []) colors.set(row.name, rowToTag(row).color)
  }
  return Object.fromEntries(colors)
}

export async function listAllTagColors(db: D1Database): Promise<Record<string, ImgbedTagColor>> {
  const { results } = await db.prepare(
    'SELECT name, color, created_at, updated_at FROM imgbed_tags ORDER BY name',
  ).all<TagRow>()
  return Object.fromEntries((results ?? []).map((row) => [row.name, rowToTag(row).color]))
}

export async function upsertTagColor(
  db: D1Database,
  name: string,
  color: ImgbedTagColor,
  now = Date.now(),
): Promise<ImgbedTag> {
  const row = await db.prepare(
    `INSERT INTO imgbed_tags (name, color, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
     ON CONFLICT(name) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at
     RETURNING name, color, created_at, updated_at`,
  ).bind(name, color, now).first<TagRow>()
  if (!row) throw new Error('imgbed_tag_color_not_saved')
  return rowToTag(row)
}

export async function deleteTagColor(db: D1Database, name: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM imgbed_tags WHERE name = ?1').bind(name).run()
  return (result.meta.changes ?? 0) > 0
}
