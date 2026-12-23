import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createApp } from '../src/worker/app'
import type { Env } from '../src/worker/env'

const APP_SHELL = '<!doctype html><html><head><script src="/boot.js"></script></head><body><div id="root"></div></body></html>'

function createAssets() {
  const requests: Array<{ method: string; pathname: string }> = []
  const files = new Map<string, { body: string; type: string }>([
    ['/index.html', { body: APP_SHELL, type: 'text/html; charset=utf-8' }],
    ['/robots.txt', { body: 'User-agent: *', type: 'text/plain; charset=utf-8' }],
  ])
  const fetch = async (input: Request | URL | string) => {
    const raw = input instanceof Request ? input.url : String(input)
    const method = input instanceof Request ? input.method : 'GET'
    const { pathname } = new URL(raw)
    requests.push({ method, pathname })
    const file = files.get(pathname)
    if (!file) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
    return new Response(file.body, {
      headers: { 'content-type': file.type, 'cache-control': 'public, must-revalidate, max-age=0' },
    })
  }
  return { fetch, requests }
}

async function get(path: string, init?: RequestInit) {
  const assets = createAssets()
  const response = await createApp().fetch(
    new Request(`https://inkstone.test${path}`, init),
    { ASSETS: assets } as unknown as Env,
  )
  return { response, assets }
}

it('serves the app shell for a document route the asset layer does not have, uncached', async () => {
  const { response, assets } = await get('/webssh')
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/html')
  expect(await response.text()).toBe(APP_SHELL)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(assets.requests.map((entry) => entry.pathname)).toEqual(['/webssh', '/index.html'])
})

it('keeps the app shell out of every cache even when the asset layer marks it cacheable', async () => {
  const { response } = await get('/index.html')
  expect(response.status).toBe(200)
  expect(await response.text()).toBe(APP_SHELL)
  expect(response.headers.get('cache-control')).toBe('no-store')
})

it('answers a missing chunk with 404 rather than the app document', async () => {
  const { response, assets } = await get('/assets/index-GbLrnAo8.js')
  expect(response.status).toBe(404)
  expect(response.headers.get('content-type') ?? '').not.toContain('text/html')
  expect(await response.text()).not.toContain('<!doctype html>')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(assets.requests.map((entry) => entry.pathname)).toEqual(['/assets/index-GbLrnAo8.js'])
})

it('answers a missing vendor file with 404 rather than the app document', async () => {
  const { response } = await get('/vendor/excalidraw/gone.js')
  expect(response.status).toBe(404)
  expect(await response.text()).not.toContain('<!doctype html>')
})

it('passes an existing asset through with its own cache policy', async () => {
  const { response } = await get('/robots.txt')
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('User-agent: *')
  expect(response.headers.get('cache-control')).toBe('public, must-revalidate, max-age=0')
})

it('does not answer a non-GET document route with the app shell', async () => {
  const { response, assets } = await get('/webssh', { method: 'POST' })
  expect(response.status).toBe(404)
  expect(assets.requests.map((entry) => entry.pathname)).toEqual(['/webssh'])
})

it('fetches only the shell for a HEAD document request', async () => {
  const { response, assets } = await get('/webssh', { method: 'HEAD' })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(assets.requests.map((entry) => `${entry.method} ${entry.pathname}`)).toEqual([
    'HEAD /webssh',
    'HEAD /index.html',
  ])
})

it('keeps the worker-side SPA shell instead of the asset layer SPA fallback', () => {
  for (const file of ['wrangler.toml', 'wrangler.kv.toml']) {
    const config = readFileSync(file, 'utf8')
    expect(config, file).toContain('not_found_handling = "none"')
    expect(config, file).not.toContain('single-page-application')
  }
})