// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { XGET_PLATFORMS } from '../src/shared/development/xget/catalog'
import {
  buildCommands,
  batchRowsToCsv,
  buildEcosystemCommands,
  convertBatch,
  buildProxyUrl,
  convertUrl,
  detectPlatform,
  detectProxyUrl,
  proxyPathFromUpstreamUrl,
  shellSingleQuote,
  upstreamUrlForPlatformPath,
} from '../src/client/features/development/xget/utils/commands'
import { resolveProxyTarget } from '../src/worker/development/xget/lib/app/handle-request'

const BASE = 'https://proxy.example/api/development/xget'

describe('the Xget URL converter', () => {
  it('reverses an accelerated link back to the upstream it maps to', () => {
    expect(
      detectProxyUrl('https://inkstone.test/api/development/xget/gh/microsoft/vscode?tab=readme'),
    ).toMatchObject({
      platform: { key: 'gh' },
      upstreamUrl: 'https://github.com/microsoft/vscode?tab=readme',
      proxyPath: '/microsoft/vscode',
    })
    expect(
      detectProxyUrl('https://xget.example/crates/serde/1.0.0/download')?.upstreamUrl,
    ).toBe('https://crates.io/api/v1/crates/serde/1.0.0/download')
    expect(detectProxyUrl('https://xget.example/crates')?.upstreamUrl).toBe(
      'https://crates.io/api/v1/crates',
    )
  })

  it('refuses to read a platform prefix out of an ordinary site path', () => {
    expect(detectProxyUrl('https://example.com/gh/microsoft/vscode')).toBeNull()
    expect(detectProxyUrl('https://github.com/microsoft/vscode')).toBeNull()
    expect(detectProxyUrl('not a url')).toBeNull()
    expect(detectProxyUrl('https://xget.example/gh')).toBeNull()
  })

  it('converts the crates root into its registry API entry point', () => {
    const detected = detectPlatform('https://crates.io')
    expect(detected?.platform.key).toBe('crates')
    const proxyPath = proxyPathFromUpstreamUrl(detected!.platform, detected!.url.pathname)
    const converted = buildProxyUrl(BASE, 'crates', proxyPath)
    expect(converted).toBe(`${BASE}/crates/`)
    expect(resolveProxyTarget('/crates/', {})).toMatchObject({
      ok: true,
      platform: 'crates',
      targetUrl: 'https://crates.io/api/v1/crates',
    })
  })

  it('round-trips every platform example through detect, convert and resolve', () => {
    expect(XGET_PLATFORMS.length).toBeGreaterThan(0)
    for (const platform of XGET_PLATFORMS) {
      const original = upstreamUrlForPlatformPath(platform, platform.example)
      const detected = detectPlatform(original)
      expect(detected?.platform.key, `${platform.key} detects its own example`).toBe(platform.key)

      const proxyPath = proxyPathFromUpstreamUrl(
        detected!.platform,
        detected!.url.pathname,
      )
      const converted = buildProxyUrl(
        BASE,
        platform.key,
        proxyPath,
        detected!.url.search,
      )
      const resolved = resolveProxyTarget(converted.slice(BASE.length), {})
      expect(resolved.ok, `${platform.key} converts its own example`).toBe(true)
      if (resolved.ok) {
        expect(resolved.targetUrl, `${platform.key} keeps the original target`).toBe(original)
      }

      const card = buildProxyUrl(BASE, platform.key, platform.example, '')
      const cardResolved = resolveProxyTarget(card.slice(BASE.length), {})
      expect(cardResolved.ok, `${platform.key} card example resolves`).toBe(true)
      if (cardResolved.ok) {
        expect(cardResolved.targetUrl, `${platform.key} card keeps the original target`).toBe(
          original,
        )
      }
    }
  })

  it('strips the upstream base path and the engine transform exactly once', () => {
    const byKey = Object.fromEntries(XGET_PLATFORMS.map((platform) => [platform.key, platform]))

    expect(
      buildProxyUrl(
        BASE,
        'crates',
        proxyPathFromUpstreamUrl(byKey.crates!, '/api/v1/crates/serde'),
      ),
    ).toBe(`${BASE}/crates/serde`)

    expect(
      buildProxyUrl(
        BASE,
        'homebrew',
        proxyPathFromUpstreamUrl(byKey.homebrew!, '/Homebrew/homebrew-core'),
      ),
    ).toBe(`${BASE}/homebrew/homebrew-core`)

    expect(
      buildProxyUrl(
        BASE,
        'homebrew-api',
        proxyPathFromUpstreamUrl(byKey['homebrew-api']!, '/api/formula/git.json'),
      ),
    ).toBe(`${BASE}/homebrew/api/formula/git.json`)

    expect(
      buildProxyUrl(
        BASE,
        'fedora',
        proxyPathFromUpstreamUrl(
          byKey.fedora!,
          '/fedora/releases/39/Everything/x86_64/os/',
        ),
      ),
    ).toBe(`${BASE}/fedora/releases/39/Everything/x86_64/os/`)
  })

  it('keeps the documented crates search reachable through one prefix', () => {
    const resolved = resolveProxyTarget('/crates/?q=serde', {})
    expect(resolved).toMatchObject({
      ok: true,
      platform: 'crates',
      targetUrl: 'https://crates.io/api/v1/crates?q=serde',
    })
  })

  it('builds the same converted result from the shared helper', () => {
    const result = convertUrl('https://github.com/a/b/archive/main.zip?download=1', BASE)
    expect(result.detected?.platform.key).toBe('gh')
    expect(result.converted).toBe(`${BASE}/gh/a/b/archive/main.zip?download=1`)
    expect(result.reversed).toBeNull()
  })
})

describe('the generated Xget commands', () => {
  it('single-quotes shell arguments so URL metacharacters cannot run commands', () => {
    expect(shellSingleQuote("a'b")).toBe("'a'\\''b'")
    const malicious = 'https://proxy.example/gh/a/$(id);b`id`.git?x=1&y=2'
    const commands = buildCommands(malicious, 'gh', { token: true })
    expect(commands).toHaveLength(4)
    for (const entry of commands) expect(entry.command).not.toContain('"')
    expect(commands[0]?.command).toContain("'http.extraHeader=X-Xget-Token: <token>'")
    for (const entry of commands.slice(1)) {
      expect(entry.command).toContain("'X-Xget-Token: <token>'")
    }
    expect(commands[0]?.command).toContain(
      "'https://proxy.example/gh/a/$(id);b%60id%60.git?x=1&y=2'",
    )
  })

  it('keeps query strings when normalising a git clone URL', () => {
    const commands = buildCommands('https://proxy.example/gh/a/b/?ref=main', 'gh')
    const clone = commands.find((entry) => entry.name === 'git clone')?.command
    expect(clone).toBe("git clone 'https://proxy.example/gh/a/b.git?ref=main'")
  })

  it('scopes the git token header to the configured proxy URL', () => {
    const commands = buildEcosystemCommands(BASE, { token: true })
    const git = commands.find((entry) => entry.id === 'git')!
    expect(git.command).toContain(
      `git config --global 'http.${BASE}/.extraHeader' 'X-Xget-Token: <token>'`,
    )
    expect(git.command).not.toContain('--global http.extraHeader')
    expect(commands.find((entry) => entry.id === 'npm')?.labelKey).toBe(
      'development.xget.settings.ecosystem.npm',
    )
  })
})

  it('batch-converts lines, reports unsupported rows and escapes CSV cells', () => {
    const rows = convertBatch(
      [
        'https://github.com/a/b/archive/main.zip',
        'not-a-url',
        'https://registry.npmjs.org/react',
      ].join('\n'),
      BASE,
    )
    expect(rows).toHaveLength(3)
    expect(rows[0]?.converted).toBe(`${BASE}/gh/a/b/archive/main.zip`)
    expect(rows[1]?.error).toBe('unsupported')
    expect(rows[2]?.platform).toBe('npm')
    const csv = batchRowsToCsv([
      { input: 'https://x.test/?a=1,2', platform: 'gh', converted: 'u', error: '' },
    ])
    expect(csv.split('\r\n')[0]).toBe('input,platform,converted,error')
    expect(csv).toContain('"https://x.test/?a=1,2"')
  })
