import { Hono, type Context } from 'hono'
import { Parser } from 'htmlparser2'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { isHttpUrl, NAV_LIMITS, normalizeLinkUrl } from '@shared/nav/model'
import { NavMetadataSchema } from '@shared/nav/validation'
import { guardedFetch, readGuardedBytes } from './safe-fetch'

const METADATA_MAX_BYTES = 512 * 1024
const METADATA_TIMEOUT_MS = 8000

interface Metadata {
  title: string
  description: string
  icon: string | null
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, NAV_LIMITS.title)
}

export function parseNavMetadata(html: string, baseUrl: string): Metadata {
  const metadata: Metadata = { title: '', description: '', icon: null }
  let inTitle = false
  let hasOgTitle = false
  let hasOgDescription = false
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'title') inTitle = true
      const key = (attributes.property ?? attributes.name ?? '').toLowerCase()
      if (name === 'meta' && key === 'og:description' && !hasOgDescription) {
        metadata.description = cleanText(attributes.content ?? '')
        hasOgDescription = true
      }
      if (name === 'meta' && key === 'description' && !hasOgDescription && !metadata.description) metadata.description = cleanText(attributes.content ?? '')
      if (name === 'meta' && key === 'og:title' && !hasOgTitle) {
        metadata.title = cleanText(attributes.content ?? '')
        hasOgTitle = true
      }
      if (name === 'link' && !metadata.icon && (attributes.rel ?? '').toLowerCase().split(/\s+/).some((rel) => rel === 'icon' || rel === 'shortcut' || rel === 'apple-touch-icon')) {
        try {
          metadata.icon = new URL(attributes.href ?? '', baseUrl).toString()
        } catch {
          metadata.icon = null
        }
      }
    },
    ontext(text) {
      if (inTitle && !hasOgTitle) metadata.title = cleanText(`${metadata.title}${text}`)
    },
    onclosetag(name) {
      if (name === 'title') inTitle = false
    },
  })
  parser.write(html)
  parser.end()
  metadata.description = metadata.description.slice(0, NAV_LIMITS.description)
  if (metadata.icon && !isHttpUrl(metadata.icon)) metadata.icon = null
  return metadata
}

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

export const navMetadataRoutes = new Hono<AppBindings>()
navMetadataRoutes.use('*', requireAuth)
navMetadataRoutes.post('/metadata', async (c) => {
  const owner = userId(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-metadata:${owner}`, maxAttempts: 30, windowMs: 60_000 },
  ]))
  const raw: unknown = await c.req.json().catch(() => null)
  const parsed = NavMetadataSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('A valid url is required')
  const url = normalizeLinkUrl(parsed.data.url)
  if (!url || !isHttpUrl(url)) throw ApiError.badRequest('A valid http url is required')
  const result = await guardedFetch(url, { method: 'GET', timeoutMs: METADATA_TIMEOUT_MS, maxRedirects: 3 })
  if (result.error) throw new ApiError(502, 'nav_metadata_unavailable', 'Metadata could not be fetched')
  if (!result.response.ok) throw new ApiError(502, 'nav_metadata_unavailable', `Metadata fetch failed: HTTP ${result.response.status}`)
  if (!(result.response.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) {
    throw new ApiError(415, 'nav_metadata_invalid', 'The address did not return an HTML page')
  }
  const bytes = await readGuardedBytes(result.response, METADATA_MAX_BYTES)
  if (!bytes?.byteLength) throw new ApiError(502, 'nav_metadata_unavailable', 'The page was empty')
  const baseUrl = result.response.url || url
  return c.json(parseNavMetadata(new TextDecoder().decode(bytes), baseUrl), 200, { 'Cache-Control': 'private, no-store' })
})
