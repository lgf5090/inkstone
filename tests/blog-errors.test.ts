import { describe, expect, it } from 'vitest'
import { BlogError, mapBlogError, type BlogErrorCode } from '../src/worker/blog/errors'
import { ApiError } from '../src/worker/lib/errors'

function mapped(code: BlogErrorCode): ApiError {
  try {
    mapBlogError(new BlogError(code))
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError)
    return error as ApiError
  }
  throw new Error('expected BlogError mapping to throw')
}

describe('BlogError API mapping', () => {
  it.each([
    ['media_missing', 404, 'not_found'],
    ['media_in_use', 409, 'conflict'],
    ['media_too_large', 413, 'payload_too_large'],
    ['media_type_not_allowed', 415, 'bad_request'],
    ['media_storage_unavailable', 503, 'storage_unavailable'],
    ['newsletter_origin_missing', 503, 'server_misconfigured'],
    ['comment_queue_full', 429, 'too_many_attempts'],
    ['blog_embed_protected', 409, 'conflict'],
    ['page_title_required', 400, 'bad_request'],
  ] as const)('maps %s to a typed API refusal', (code, status, apiCode) => {
    const error = mapped(code)
    expect(error.status).toBe(status)
    expect(error.code).toBe(apiCode)
    expect(error.message).not.toBe(code)
  })

  it('preserves errors outside the Blog domain', () => {
    const original = new Error('database unavailable')
    expect(() => mapBlogError(original)).toThrow(original)
  })
})
