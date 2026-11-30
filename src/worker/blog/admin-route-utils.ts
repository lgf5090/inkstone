import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { MEDIA_MAX_BYTES } from './media'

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

export function mapContentError(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  switch (message) {
    case 'taxonomy_kind_invalid': throw ApiError.badRequest('Invalid taxonomy kind')
    case 'taxonomy_name_required': throw ApiError.badRequest('A name is required')
    case 'taxonomy_in_use': throw ApiError.conflict('Move the posts that use this taxonomy first')
    case 'taxonomy_item_missing': throw ApiError.badRequest('The selected taxonomy does not exist')
    case 'blog_post_missing': throw ApiError.notFound('Post not found')
    case 'collection_item_missing': throw ApiError.notFound('Item not found')
    case 'collection_field_required': throw ApiError.badRequest('Fill in the required fields')
    case 'collection_value_too_large': throw ApiError.badRequest('One of the fields is too large')
    case 'invalid_json': throw ApiError.badRequest('One of the JSON fields is invalid')
    case 'media_storage_unavailable': throw new ApiError(503, 'storage_unavailable', 'Blog storage is not configured')
    case 'media_too_large': throw new ApiError(413, 'payload_too_large', `Files must be at most ${Math.floor(MEDIA_MAX_BYTES / 1024 / 1024)} MiB`)
    case 'media_type_not_allowed': throw new ApiError(415, 'bad_request', 'This file type is not allowed')
    case 'media_missing': throw ApiError.notFound('Media not found')
    case 'media_in_use': throw ApiError.conflict('This asset is still referenced by a post')
    case 'page_title_required': throw ApiError.badRequest('A page title is required')
    case 'page_missing': throw ApiError.notFound('Page not found')
    default: throw error
  }
}
