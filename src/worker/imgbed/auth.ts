import type { Context } from 'hono'
import type { AppBindings } from '../env'
import type { ImgbedTokenScope } from '@shared/imgbed/model'
import { ApiError } from '../lib/errors'
import { resolveToken, scopeAllows } from './tokens'
import { guestClaimActorKey, readGuestClaimCookie, type GuestClaim } from './guest-claims'

export interface ImgbedActor {
  kind: 'session' | 'token' | 'guest'
  userId: string
  role: 'owner' | 'member' | null
  scopes: ImgbedTokenScope[]
  actorKey: string
  guestClaim?: GuestClaim
}

export type ImgbedContext = Context<AppBindings>

export function imgbedFileScope(actor: ImgbedActor | null): { userId?: string } {
  if (!actor) throw ApiError.unauthenticated()
  return actor.kind === 'session' && actor.role === 'owner' ? {} : { userId: actor.userId }
}

const INSTANCE_ADMIN_PATH = /^\/api\/imgbed\/(?:tokens(?:\/|$)|channels(?:\/|$)|settings\/|manage\/(?:albums(?:\/|$)|backup(?:\/|$)|restore$|customers(?:\/|$)|quota$))/

export async function resolveImgbedActor(c: ImgbedContext): Promise<ImgbedActor | null> {
  const authorization = c.req.header('authorization') ?? ''
  const bearer = /^Bearer\s+(img_[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1]
  if (bearer) {
    const resolved = await resolveToken(c.env.DB, bearer)
    if (!resolved) return null
    return {
      kind: 'token',
      userId: resolved.userId,
      role: null,
      scopes: resolved.scopes,
      actorKey: `token:${resolved.id}`,
    }
  }
  const user = c.get('user')
  if (!user) {
    const claim = await readGuestClaimCookie(c)
    if (!claim) return null
    return {
      kind: 'guest',
      userId: guestClaimActorKey(claim.tokenHash),
      role: null,
      scopes: ['upload'],
      actorKey: guestClaimActorKey(claim.tokenHash),
      guestClaim: claim,
    }
  }
  return {
    kind: 'session',
    userId: user.id,
    role: user.role,
    scopes: user.role === 'owner' ? ['list', 'upload', 'delete', 'manage'] : ['list', 'upload'],
    actorKey: `session:${user.id}`,
  }
}

export async function requireImgbedActor(
  c: ImgbedContext,
  scope: ImgbedTokenScope,
): Promise<ImgbedActor> {
  const actor = await resolveImgbedActor(c)
  if (!actor) throw ApiError.unauthenticated()
  if (actor.kind === 'guest') {
    if (scope !== 'upload') throw ApiError.forbidden('Guest access only permits uploads')
    return actor
  }
  if (actor.kind === 'session' && actor.role !== 'owner') {
    if (scope === 'delete' || scope === 'manage') throw ApiError.forbidden('Owner access required')
    return actor
  }
  if (actor.kind === 'token' && scope === 'manage' && INSTANCE_ADMIN_PATH.test(new URL(c.req.url).pathname)) {
    throw ApiError.forbidden('Owner session access required')
  }
  if (actor.kind === 'token' && !scopeAllows(actor.scopes, scope)) {
    throw ApiError.forbidden(`This token does not carry the ${scope} scope`)
  }
  return actor
}

export function isImgbedPrivilegedActor(actor: ImgbedActor | null): boolean {
  if (!actor) return false
  if (actor.kind === 'session') return actor.role === 'owner'
  if (actor.kind === 'token') return scopeAllows(actor.scopes, 'manage')
  return false
}

export function canImgbedLibraryPreview(actor: ImgbedActor | null, file: { uploaderId: string | null }): boolean {
  if (!actor || actor.kind === 'guest') return false
  if (actor.kind === 'token' && !['list', 'delete', 'manage'].some((scope) => scopeAllows(actor.scopes, scope as ImgbedTokenScope))) return false
  if (isImgbedPrivilegedActor(actor)) return true
  return Boolean(actor.userId) && file.uploaderId === actor.userId
}
