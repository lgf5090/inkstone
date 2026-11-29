interface DirectoryRow {
  path: string
  created_at: number
  updated_at: number
}

export function pathWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(root ? `${root}/` : '')
}

function parentPaths(path: string): string[] {
  const segments = path.split('/').filter(Boolean)
  return segments.map((_, index) => segments.slice(0, index + 1).join('/'))
}

export async function getDavDirectory(db: D1Database, path: string): Promise<DirectoryRow | null> {
  if (!path) return { path: '', created_at: 0, updated_at: 0 }
  return db.prepare('SELECT path, created_at, updated_at FROM imgbed_dav_directories WHERE path = ?1').bind(path).first<DirectoryRow>()
}

export async function listDavChildDirectories(db: D1Database, dir: string): Promise<string[]> {
  const prefix = dir ? `${dir}/` : ''
  const { results } = await db.prepare(
    `SELECT path FROM imgbed_dav_directories
      WHERE substr(path, 1, length(?1)) = ?1
        AND instr(substr(path, length(?1) + 1), '/') = 0
      ORDER BY path`,
  ).bind(prefix).all<{ path: string }>()
  return (results ?? []).map((row) => row.path)
}

export async function listDavDirectoriesUnder(db: D1Database, path: string): Promise<string[]> {
  if (!path) {
    const { results } = await db.prepare('SELECT path FROM imgbed_dav_directories ORDER BY path').all<{ path: string }>()
    return (results ?? []).map((row) => row.path)
  }
  const { results } = await db.prepare(
    `SELECT path FROM imgbed_dav_directories
      WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2 ORDER BY path`,
  ).bind(path, `${path}/`).all<{ path: string }>()
  return (results ?? []).map((row) => row.path)
}

export async function ensureDavDirectories(db: D1Database, path: string, now = Date.now()): Promise<void> {
  const statements = parentPaths(path).map((directory) => db.prepare(
    `INSERT INTO imgbed_dav_directories (path, created_at, updated_at) VALUES (?1, ?2, ?2)
     ON CONFLICT(path) DO UPDATE SET updated_at = excluded.updated_at`,
  ).bind(directory, now))
  if (statements.length) await db.batch(statements)
}

export async function deleteDavDirectories(db: D1Database, path: string): Promise<void> {
  if (!path) {
    await db.prepare('DELETE FROM imgbed_dav_directories').run()
    return
  }
  await db.prepare(
    'DELETE FROM imgbed_dav_directories WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2',
  ).bind(path, `${path}/`).run()
}

export async function moveDavDirectories(db: D1Database, source: string, target: string): Promise<void> {
  const paths = await listDavDirectoriesUnder(db, source)
  if (!paths.length) return
  const now = Date.now()
  const statements: D1PreparedStatement[] = paths.map((path) => {
    const suffix = path === source ? '' : path.slice(source.length)
    return db.prepare(
      `INSERT INTO imgbed_dav_directories (path, created_at, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(path) DO UPDATE SET updated_at = excluded.updated_at`,
    ).bind(`${target}${suffix}`, now, now)
  })
  statements.push(...paths.map((path) => db.prepare('DELETE FROM imgbed_dav_directories WHERE path = ?1').bind(path)))
  await db.batch(statements)
}

export async function deleteDavPropertiesUnder(db: D1Database, path: string): Promise<void> {
  if (!path) {
    await db.prepare('DELETE FROM imgbed_dav_properties').run()
    return
  }
  await db.prepare(
    'DELETE FROM imgbed_dav_properties WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2',
  ).bind(path, `${path}/`).run()
}

export async function deleteDavLocksUnder(db: D1Database, path: string): Promise<void> {
  if (!path) {
    await db.prepare('DELETE FROM imgbed_dav_locks').run()
    return
  }
  await db.prepare(
    'DELETE FROM imgbed_dav_locks WHERE path = ?1 OR substr(path, 1, length(?2)) = ?2',
  ).bind(path, `${path}/`).run()
}
