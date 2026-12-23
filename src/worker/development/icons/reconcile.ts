import type { Env } from '../../env'

export interface ReconcileReport {
  scanned: number
  deleted: number
  truncated: boolean
  scannedAt: number
}

async function referencedKeys(env: Env): Promise<Set<string>> {
  const keys = new Set<string>()
  const queries = [
    'SELECT r2_key AS key, thumb_key AS thumb FROM development_icons_assets',
    'SELECT r2_key AS key, NULL AS thumb FROM development_icons_exports',
    'SELECT DISTINCT r2_key AS key, NULL AS thumb FROM development_icons_job_outputs',
  ]
  for (const sql of queries) {
    const rows = await env.DB.prepare(sql).all<{ key: string | null; thumb: string | null }>()
    for (const row of rows.results ?? []) {
      if (row.key) keys.add(row.key)
      if (row.thumb) keys.add(row.thumb)
    }
  }
  return keys
}

export async function reconcileIconObjects(env: Env, maxObjects = 2000): Promise<ReconcileReport> {
  if (!env.FILES) throw new Error('File storage is not configured')
  const referenced = await referencedKeys(env)
  let scanned = 0
  let deleted = 0
  let cursor: string | undefined
  let truncated = false
  const pendingDeletes: string[] = []
  while (scanned < maxObjects) {
    const page = await env.FILES.list({ prefix: 'development/icons/', limit: 250, cursor })
    const objects = page.objects ?? []
    for (const object of objects) {
      if (scanned >= maxObjects) {
        truncated = true
        break
      }
      scanned += 1
      if (!referenced.has(object.key)) pendingDeletes.push(object.key)
    }
    if (truncated || !page.truncated || !page.cursor) break
    cursor = page.cursor
  }
  for (let index = 0; index < pendingDeletes.length; index += 100) {
    const slice = pendingDeletes.slice(index, index + 100)
    await env.FILES.delete(slice)
    deleted += slice.length
  }
  return { scanned, deleted, truncated, scannedAt: Date.now() }
}