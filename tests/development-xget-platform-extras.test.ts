import { describe, expect, it } from 'vitest'
import { XGET_PLATFORM_BY_KEY } from '../src/shared/development/xget/catalog'
import { buildPlatformSnippets } from '../src/client/features/development/xget/utils/platform-extras'

const BASE = 'https://proxy.example/api/development/xget'

describe('Xget platform snippets', () => {
  it('builds OpenAI-compatible base URL environment variables', () => {
    const snippets = buildPlatformSnippets(XGET_PLATFORM_BY_KEY['ip-openai'], BASE)
    expect(snippets.some((entry) => entry.command === `export OPENAI_BASE_URL='${BASE}/ip/openai/v1'`)).toBe(true)
    expect(snippets.some((entry) => entry.command.includes('/ip/openai/v1/models'))).toBe(true)
  })

  it('builds root Docker pull and daemon mirror snippets', () => {
    const snippets = buildPlatformSnippets(XGET_PLATFORM_BY_KEY['cr-docker'], BASE)
    expect(snippets.some((entry) => entry.command === "docker pull 'proxy.example/library/nginx:latest'")).toBe(true)
    const daemon = snippets.find((entry) => entry.id === 'docker-daemon')
    expect(daemon?.command).toContain('registry-mirrors')
    expect(daemon?.command).toContain('https://proxy.example')
  })

  it('returns no snippets for plain file platforms', () => {
    expect(buildPlatformSnippets(XGET_PLATFORM_BY_KEY.gh, BASE)).toEqual([])
  })
})