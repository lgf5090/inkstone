/**
 * Public sharing and form intake, modelled on the assistant's share links: a slug is the capability, an
 * optional password hash gates it, and an expiry lapses it. The hash never leaves the server; the
 * management answer carries only `hasPassword`. Reading increments the view counter and returns the
 * board bundle at viewer role, trimmed to the entities the shared board actually renders: neither the
 * member roster nor names referenced only by hidden comments travel to an anonymous reader.
 */
import type { ProjectBoard, ProjectBoardBundle, ProjectIntakeConfig, ProjectShare } from '@shared/project/model'
import { projectMultiValueIds, projectRoleAtLeast } from '@shared/project/model'
import { PROJECT_LIMITS } from '@shared/project/limits'
import { ProjectIntakeConfigSchema } from '@shared/project/validation'
import { newSlug } from '../lib/id'
import { hashPassword, verifyPassword } from '../lib/password'
import { ApiError } from '../lib/errors'
import { assertAttemptBudget, assertNotLocked, clearLoginFailures, consumeAttemptBudget, recordLoginFailure, type AttemptBudgetTarget } from '../lib/throttle'
import { readProjectBoardBundle } from './bundle'
import { readCachedPublicShareBundle, writeCachedPublicShareBundle } from './share-cache'
import { projectRoleForBoard } from './visibility'

interface ShareRow {
  slug: string
  board_id: string
  user_id: string
  password_hash: string | null
  expires_at: number | null
  views: number
  show_comments: number
  intake_config: string
  created_at: number
}

const DEFAULT_INTAKE_CONFIG: ProjectIntakeConfig = { enabled: false, editable: false, title: '', propertyIds: [], requiredPropertyIds: [] }

function parseIntakeConfig(raw: string): ProjectIntakeConfig {
  const value = JSON.parse(raw) as unknown
  const parsed = ProjectIntakeConfigSchema.safeParse(value && typeof value === 'object' && !Array.isArray(value)
    ? { editable: false, ...value }
    : value)
  if (!parsed.success) throw new Error('Invalid project share intake config')
  return parsed.data
}

function rowToShare(row: ShareRow): ProjectShare {
  return {
    slug: row.slug,
    boardId: row.board_id,
    hasPassword: row.password_hash !== null,
    expiresAt: row.expires_at,
    views: row.views,
    showComments: row.show_comments !== 0,
    intake: parseIntakeConfig(row.intake_config),
    createdAt: row.created_at,
  }
}

export async function getProjectShare(db: D1Database, boardId: string, userId: string): Promise<ProjectShare | null> {
  const row = await db.prepare('SELECT * FROM project_shares WHERE board_id = ?1 AND user_id = ?2').bind(boardId, userId).first<ShareRow>()
  return row ? rowToShare(row) : null
}

export async function putProjectShare(
  db: D1Database,
  board: ProjectBoard,
  userId: string,
  input: { password?: string | null, expiresAt?: number | null, showComments?: boolean, intake?: ProjectIntakeConfig },
  now: number,
): Promise<ProjectShare> {
  const existing = await db.prepare('SELECT * FROM project_shares WHERE board_id = ?1 AND user_id = ?2').bind(board.id, userId).first<ShareRow>()
  let passwordHash = existing?.password_hash ?? null
  if (input.password === null) passwordHash = null
  else if (input.password !== undefined) passwordHash = await hashPassword(input.password)
  const expiresAt = input.expiresAt === undefined ? (existing?.expires_at ?? null) : input.expiresAt
  const showComments = input.showComments === undefined ? (existing?.show_comments ?? 0) : (input.showComments ? 1 : 0)
  const intake = input.intake === undefined ? (existing ? parseIntakeConfig(existing.intake_config) : DEFAULT_INTAKE_CONFIG) : input.intake
  const intakeConfig = JSON.stringify(intake)
  if (existing) {
    const slug = input.password === undefined ? existing.slug : newSlug()
    await db.prepare('UPDATE project_shares SET slug = ?1, password_hash = ?2, expires_at = ?3, show_comments = ?4, intake_config = ?5 WHERE slug = ?6')
      .bind(slug, passwordHash, expiresAt, showComments, intakeConfig, existing.slug).run()
    return rowToShare({ ...existing, slug, password_hash: passwordHash, expires_at: expiresAt, show_comments: showComments, intake_config: intakeConfig })
  }
  const slug = newSlug()
  await db.prepare(
    'INSERT INTO project_shares (slug, board_id, user_id, password_hash, expires_at, views, show_comments, intake_config, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8)',
  ).bind(slug, board.id, userId, passwordHash, expiresAt, showComments, intakeConfig, now).run()
  return { slug, boardId: board.id, hasPassword: passwordHash !== null, expiresAt, views: 0, showComments: showComments !== 0, intake, createdAt: now }
}

export async function deleteProjectShare(db: D1Database, boardId: string, userId: string): Promise<void> {
  await db.prepare('DELETE FROM project_shares WHERE board_id = ?1 AND user_id = ?2').bind(boardId, userId).run()
}

/**
 * The passcode ledger, keyed per surface.
 *
 * The note share and the collection directory budget the same gate with the same numbers; a project's
 * public answer is wider than either — the whole board bundle — so an unbudgeted slug would be the
 * cheapest of the three to walk. The namespace is its own so probing a board can never lock a note's
 * reader out, and the budgets match so no surface is the soft one.
 */
function projectShareThrottle(slug: string, ip: string): { lockTargets: string[], workTargets: AttemptBudgetTarget[] } {
  return {
    lockTargets: [`project-share:${slug}:ip:${ip}`],
    workTargets: [
      { key: `project-share-work:${slug}:ip:${ip}`, maxAttempts: 8, windowMs: 10 * 60 * 1000 },
      { key: `project-share-work:${slug}`, maxAttempts: 60, windowMs: 10 * 60 * 1000, lockMs: 60_000 },
    ],
  }
}

export interface PublicProjectShareContext {
  row: ShareRow
  board: ProjectBoard
  intake: ProjectIntakeConfig
}

export async function authorizePublicProjectShare(
  db: D1Database,
  slug: string,
  password: string | undefined,
  now: number,
  ip: string,
  mode: 'read' | 'intake' | 'guest',
): Promise<PublicProjectShareContext> {
  await assertAttemptBudget(async () => {
    await consumeAttemptBudget(db, mode === 'read' ? [
      { key: `project-share-read:${slug}:ip:${ip}`, maxAttempts: 20, windowMs: 10 * 60 * 1000 },
      { key: `project-share-read:ip:${ip}`, maxAttempts: 60, windowMs: 10 * 60 * 1000 },
    ] : mode === 'intake' ? [
      { key: `project-intake:${slug}:ip:${ip}`, maxAttempts: 10, windowMs: 10 * 60 * 1000 },
      { key: `project-intake:ip:${ip}`, maxAttempts: 30, windowMs: 10 * 60 * 1000 },
    ] : [
      { key: `project-guest:${slug}:ip:${ip}`, maxAttempts: 30, windowMs: 10 * 60 * 1000 },
      { key: `project-guest:ip:${ip}`, maxAttempts: 60, windowMs: 10 * 60 * 1000 },
    ])
  })
  const row = await db.prepare('SELECT * FROM project_shares WHERE slug = ?1').bind(slug).first<ShareRow>()
  if (!row) throw ApiError.notFound('Share not found')
  if (row.expires_at !== null && row.expires_at <= now) throw ApiError.notFound('Share not found')
  const boardRow = await db.prepare('SELECT * FROM project_boards WHERE id = ?1 AND delete_at = 0 AND archived = 0').bind(row.board_id).first<{ id: string, owner_id: string, type: string, minimum_role: string, title: string, description: string, icon: string, show_description: number, is_template: number, template_version: number, created_by: string, modified_by: string, create_at: number, update_at: number, delete_at: number, archived: number }>()
  if (!boardRow) throw ApiError.notFound('Share not found')
  const creatorRole = await projectRoleForBoard(db, boardRow.id, row.user_id)
  if (!creatorRole || !projectRoleAtLeast(creatorRole, 'admin')) throw ApiError.notFound('Share not found')
  if (row.password_hash !== null) {
    if (!password) throw ApiError.unauthenticated('An access password is required')
    const targets = projectShareThrottle(slug, ip)
    await assertAttemptBudget(async () => {
      await assertNotLocked(db, targets.lockTargets)
      await consumeAttemptBudget(db, targets.workTargets)
    })
    if (!(await verifyPassword(password, row.password_hash))) {
      await recordLoginFailure(db, targets.lockTargets)
      throw new ApiError(401, 'invalid_credentials', 'Incorrect passcode')
    }
    await clearLoginFailures(db, [...targets.lockTargets, ...targets.workTargets.map((target) => target.key)])
  }
  const board: ProjectBoard = {
    id: boardRow.id, ownerId: boardRow.owner_id, type: boardRow.type as ProjectBoard['type'], minimumRole: boardRow.minimum_role as ProjectBoard['minimumRole'],
    title: boardRow.title, description: boardRow.description, icon: boardRow.icon, showDescription: boardRow.show_description === 1,
    isTemplate: boardRow.is_template === 1, templateVersion: boardRow.template_version, createdBy: boardRow.created_by, modifiedBy: boardRow.modified_by,
    createAt: boardRow.create_at, updateAt: boardRow.update_at, deleteAt: boardRow.delete_at, archived: boardRow.archived !== 0,
  }
  return { row, board, intake: parseIntakeConfig(row.intake_config) }
}

export interface PublicShareReadOptions {
  countView?: boolean
  limit?: number
}

export async function readPublicProjectShare(
  db: D1Database,
  slug: string,
  password: string | undefined,
  now: number,
  ip: string,
  options: PublicShareReadOptions = {},
): Promise<ProjectBoardBundle> {
  const { row, board, intake } = await authorizePublicProjectShare(db, slug, password, now, ip, 'read')
  if (options.countView !== false) {
    await db.prepare('UPDATE project_shares SET views = views + 1 WHERE slug = ?1').bind(slug).run()
  }
  let bundle = readCachedPublicShareBundle(board.id, now)
  if (!bundle) {
    bundle = await readProjectBoardBundle(db, board, 'viewer', undefined, { limit: options.limit ?? PROJECT_LIMITS.bundleCards })
    writeCachedPublicShareBundle(board.id, bundle, now)
  }
  const comments = row.show_comments === 0 ? [] : bundle.comments
  const referenced = new Set<string>()
  for (const card of bundle.cards) {
    referenced.add(card.createdBy)
    referenced.add(card.modifiedBy)
    for (const property of bundle.properties) {
      if (property.type !== 'person' && property.type !== 'multiPerson') continue
      for (const id of projectMultiValueIds(card.values[property.id] ?? '')) referenced.add(id)
    }
  }
  for (const comment of comments) referenced.add(comment.authorId)
  const people = Object.fromEntries(Object.entries(bundle.people).filter(([id]) => referenced.has(id)))
  return {
    ...bundle,
    members: [],
    comments,
    people,
    intake: intake.enabled ? intake : null,
    ...(bundle.cardsHasMore ? { cardsTruncated: true } : {}),
  }
}