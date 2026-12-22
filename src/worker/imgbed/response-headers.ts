import type { Context, Next } from 'hono'

/** Management JSON must not be revalidated or cached by browsers and shared proxies. */
export async function imgbedNoStoreMiddleware(c: Context, next: Next): Promise<void> {
  await next()
  if (c.res?.headers.has('Cache-Control')) return
  c.res.headers.set('Cache-Control', 'no-store')
}