import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'

export function userId(c: Context<AppBindings>): string {
  const id = c.get('userId')
  if (!id) throw ApiError.unauthenticated()
  return id
}

export function queryInt(c: Context<AppBindings>, name: string, fallback: number, min: number, max: number): number {
  const raw = Number(c.req.query(name) ?? String(fallback))
  if (!Number.isFinite(raw)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(raw)))
}

export function pageQuery(c: Context<AppBindings>): { page: number; limit: number } {
  return {
    page: queryInt(c, 'page', 1, 1, Number.MAX_SAFE_INTEGER),
    limit: queryInt(c, 'limit', 20, 1, 100),
  }
}

export { mapBlogError as mapContentError } from './errors'
