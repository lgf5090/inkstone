import type { Context, Next } from 'hono'

export async function imgbedNoStoreMiddleware(c: Context, next: Next): Promise<void> {
  await next()
  if (c.res?.headers.has('Cache-Control')) return
  c.res.headers.set('Cache-Control', 'no-store')
}
