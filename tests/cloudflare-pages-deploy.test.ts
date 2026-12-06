// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createZip } from '../src/shared/zip'
import { deployPagesProject } from '../src/worker/cloudflare/deploy'
import { cfJson, stubCloudflare } from './cloudflare-fixtures'

const account = {
  row: {
    id: 'a'.repeat(26),
    cf_account_id: 'cf-a',
  },
  auth: {
    auth_type: 'token' as const,
    api_token: 'token-a',
  },
}

afterEach(() => vi.unstubAllGlobals())

describe('Pages direct upload', () => {
  it('maps every path to its content hash and uploads each hash once', async () => {
    let uploaded: FormData | null = null
    stubCloudflare((url, init) => {
      if (url.pathname === '/client/v4/accounts/cf-a/pages/projects/demo' && (init?.method ?? 'GET') === 'GET') {
        return cfJson({ name: 'demo', deployment_configs: {} })
      }
      if (url.pathname === '/client/v4/accounts/cf-a/pages/projects/demo/deployments' && init?.method === 'POST') {
        uploaded = init.body as FormData
        return cfJson({ url: 'https://demo.pages.dev' })
      }
      return cfJson([])
    })

    const html = new TextEncoder().encode('<h1>hello</h1>')
    const zip = createZip([
      { path: 'index.html', data: html },
      { path: 'assets/app.js', data: new TextEncoder().encode('console.log(1)') },
      { path: 'copy.html', data: html },
    ])

    const result = await deployPagesProject({
      account: account as never,
      name: 'demo',
      zip,
      vars: [],
      bindings: [],
    })

    expect(result.url).toBe('https://demo.pages.dev')
    expect(uploaded).not.toBeNull()
    const manifest = JSON.parse(await (uploaded!.get('manifest') as Blob).text()) as Record<string, string>
    expect(Object.keys(manifest).sort()).toEqual(['/assets/app.js', '/copy.html', '/index.html'])
    expect(manifest['/index.html']).toBe(manifest['/copy.html'])
    expect(manifest['/index.html']).toMatch(/^[0-9a-f]{32}$/)

    const parts = [...uploaded!.keys()].filter((key) => key !== 'manifest')
    expect(parts).toHaveLength(2)
    expect(parts).toContain(manifest['/index.html'])
    expect(parts).toContain(manifest['/assets/app.js'])
  })
})
