export type DavLockScope = 'exclusive' | 'shared'
export type DavLockDepth = '0' | 'infinity'

export interface DavLock {
  token: string
  root: string
  scope: DavLockScope
  depth: DavLockDepth
  owner: string
  expiresAt: number
}

interface LockRow {
  token: string
  path: string
  scope: string
  depth: string
  owner: string
  expires_at: number
}

const TOKEN_PREFIX = 'opaquelocktoken:'
const DEFAULT_SECONDS = 3600
const MIN_SECONDS = 15
const MAX_SECONDS = 7 * 24 * 60 * 60
const MAX_LOCKS = 500

export function lockCovers(lock: DavLock, path: string): boolean {
  if (lock.depth === '0') return lock.root === path
  return path === lock.root || path.startsWith(lock.root ? `${lock.root}/` : '')
}

function requestedLockCovers(root: string, depth: DavLockDepth, path: string): boolean {
  return depth === '0' ? root === path : path === root || path.startsWith(root ? `${root}/` : '')
}

export function parseLockDepth(header: string | undefined): DavLockDepth {
  return header?.trim().toLowerCase() === '0' ? '0' : 'infinity'
}

export function parseLockScope(xml: string): DavLockScope {
  return /<(?:[A-Za-z0-9_-]+:)?shared\b/i.test(xml) ? 'shared' : 'exclusive'
}

export function parseLockTimeoutSeconds(header: string | undefined): number {
  const match = /Second-(\d{1,10})/i.exec(header ?? '')
  if (!match) return DEFAULT_SECONDS
  const seconds = Number(match[1])
  if (!Number.isFinite(seconds) || seconds < MIN_SECONDS) return MIN_SECONDS
  return Math.min(MAX_SECONDS, Math.trunc(seconds))
}

export function parseLockOwner(xml: string): string {
  const owner = /<(?:[A-Za-z0-9_-]+:)?owner\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?owner>/i.exec(xml)?.[1] ?? ''
  return owner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

export function presentedLockTokens(ifHeader: string | undefined, lockTokenHeader: string | undefined): string[] {
  const tokens = new Set<string>()
  for (const header of [ifHeader, lockTokenHeader]) {
    if (!header || /(?:^|[\s(])(?:No|Not)\s/i.test(header)) continue
    for (const match of header.matchAll(/<([^<>]+)>/g)) {
      const token = match[1]?.trim() ?? ''
      if (token.startsWith(TOKEN_PREFIX)) tokens.add(token)
    }
  }
  return [...tokens]
}

function rowToLock(row: LockRow): DavLock {
  return {
    token: row.token,
    root: row.path,
    scope: row.scope === 'shared' ? 'shared' : 'exclusive',
    depth: row.depth === '0' ? '0' : 'infinity',
    owner: row.owner,
    expiresAt: row.expires_at,
  }
}

export async function activeLocks(db: D1Database, now = Date.now()): Promise<DavLock[]> {
  const { results } = await db.prepare(
    `SELECT token, path, scope, depth, owner, expires_at FROM imgbed_dav_locks
      WHERE expires_at > ?1 ORDER BY created_at, token LIMIT ${MAX_LOCKS}`,
  ).bind(now).all<LockRow>()
  return (results ?? []).map(rowToLock)
}

export async function sweepExpiredLocks(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare('DELETE FROM imgbed_dav_locks WHERE expires_at <= ?1').bind(now).run()
}

export async function createLock(input: {
  db: D1Database
  root: string
  scope: DavLockScope
  depth: DavLockDepth
  owner: string
  seconds: number
  now?: number
  tokens?: string[]
}): Promise<{ lock: DavLock } | { conflict: DavLock } | { limit: true }> {
  const now = input.now ?? Date.now()
  const existing = await activeLocks(input.db, now)
  if (existing.length >= MAX_LOCKS) return { limit: true }
  const heldByOthers = existing.filter((lock) => !input.tokens?.includes(lock.token))
  const conflict = heldByOthers.find((lock) =>
    (lockCovers(lock, input.root) || requestedLockCovers(input.root, input.depth, lock.root))
    && (input.scope === 'exclusive' || lock.scope === 'exclusive'),
  )
  if (conflict) return { conflict }
  const lock: DavLock = {
    token: `${TOKEN_PREFIX}${crypto.randomUUID()}`,
    root: input.root,
    scope: input.scope,
    depth: input.depth,
    owner: input.owner,
    expiresAt: now + input.seconds * 1000,
  }
  await input.db.prepare(
    `INSERT INTO imgbed_dav_locks (token, path, scope, depth, owner, expires_at, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  ).bind(lock.token, lock.root, lock.scope, lock.depth, lock.owner, lock.expiresAt, now).run()
  return { lock }
}

export async function refreshLock(input: {
  db: D1Database
  root: string
  token: string
  seconds: number
  now?: number
}): Promise<DavLock | null> {
  const now = input.now ?? Date.now()
  const lock = (await activeLocks(input.db, now)).find((entry) => entry.token === input.token && entry.root === input.root)
  if (!lock) return null
  const expiresAt = now + input.seconds * 1000
  await input.db.prepare('UPDATE imgbed_dav_locks SET expires_at = ?1 WHERE token = ?2').bind(expiresAt, lock.token).run()
  return { ...lock, expiresAt }
}

export async function releaseLock(db: D1Database, root: string, token: string, now = Date.now()): Promise<boolean> {
  const lock = (await activeLocks(db, now)).find((entry) => entry.token === token && entry.root === root)
  if (!lock) return false
  await db.prepare('DELETE FROM imgbed_dav_locks WHERE token = ?1').bind(token).run()
  return true
}

export async function blockingLock(input: {
  db: D1Database
  path: string
  tokens: string[]
  now?: number
}): Promise<DavLock | null> {
  const locks = await activeLocks(input.db, input.now ?? Date.now())
  return locks.find((lock) => lockCovers(lock, input.path) && !input.tokens.includes(lock.token)) ?? null
}
