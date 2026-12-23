// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XgetSettings, XgetStatsSummary } from '../src/shared/development/xget/types'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { ConverterBar } from '../src/client/features/development/xget/components/ConverterBar'
import { PlatformBadge } from '../src/client/features/development/xget/components/PlatformBadge'
import { SettingsPanel } from '../src/client/features/development/xget/components/SettingsPanel'
import { HelpView } from '../src/client/features/development/xget/components/HelpView'
import { StatsView } from '../src/client/features/development/xget/components/StatsView'
import type { XgetHistoryItem } from '../src/client/features/development/xget/lib/history'
import { xgetTooltipOptions } from '../src/client/features/development/xget/lib/chart-options'
import type { ChartColors } from '../src/client/components/chart-canvas'

const apiMocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  setToken: vi.fn(),
  testTarget: vi.fn(),
  probeTarget: vi.fn(),
  testToken: vi.fn(),
  getStats: vi.fn(),
  clearStats: vi.fn(),
  getAudit: vi.fn(),
}))

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/components/overlay')>()),
  confirm: vi.fn(async () => true),
}))

vi.mock('../src/client/features/development/xget/api', () => ({
  xgetApi: apiMocks,
  describeXgetError: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

vi.mock('../src/client/components/chart-canvas', () => ({
  ChartCanvas: () => null,
}))

const SETTINGS: XgetSettings = {
  proxy_base_url: 'https://inkstone.test/api/development/xget',
  platform_count: 84,
  has_proxy_token: false,
  can_manage: true,
  config: {
    timeout_seconds: 30,
    total_timeout_seconds: 60,
    max_retries: 3,
    retry_delay_ms: 1000,
    cache_duration: 300,
    allow_anonymous: true,
    proxy_access_mode: 'members',
    protocol_override_methods: true,
    root_index_enabled: true,
    cache_generation: 0,
    rate_limit_per_minute: 600,
    allowed_methods: ['GET', 'HEAD'],
    allowed_origins: ['*'],
    max_path_length: 2048,
  },
}

const SUMMARY: XgetStatsSummary = {
  total: 12,
  ok: 11,
  okRate: 91.7,
  today: 2,
  platformCount: 1,
  platforms: [{ platform: 'gh', count: 8, ok: 8, pct: 66.7 }],
  trend: [
    { day: '2026-10-01', count: 5, ok: 5 },
    { day: '2026-10-02', count: 7, ok: 6 },
  ],
  trendByCategory: [
    { day: '2026-10-01', code: 5, package: 0, linux: 0, misc: 0, ai: 0, registry: 0 },
    { day: '2026-10-02', code: 7, package: 0, linux: 0, misc: 0, ai: 0, registry: 0 },
  ],
  cache: { hits: 8, misses: 2, bypasses: 2, hitRate: 80 },
}

let rendered: RenderedElement | null = null

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((entry) => entry.textContent?.includes(label))
  if (!found) throw new Error(`missing button ${label}`)
  return found as HTMLButtonElement
}

function setInput(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setValue?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function Harness({
  initial,
  proxyBase,
  history,
}: {
  initial: string
  proxyBase: string
  history: XgetHistoryItem[]
}) {
  const [input, setInput] = useState(initial)
  const [signal, setSignal] = useState(0)
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setInput('https://github.com/a/b/archive/refs/heads/main.zip')
          setSignal((value) => value + 1)
        }}
      >
        reuse
      </button>
      <ConverterBar
        proxyBase={proxyBase}
        input={input}
        onInputChange={setInput}
        convertSignal={signal}
        onHistory={(item) => history.push(item)}
      />
    </div>
  )
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  vi.clearAllMocks()
  apiMocks.getStats.mockResolvedValue(SUMMARY)
  apiMocks.getAudit.mockResolvedValue({
    entries: [{ id: 1, at: Date.now(), actor: 'user:owner', action: 'token.set', detail: '' }],
    total: 1,
  })
  apiMocks.saveSettings.mockResolvedValue({ config: SETTINGS.config })
  apiMocks.setToken.mockResolvedValue({ has_proxy_token: true })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('the Xget converter', () => {
  it('converts the example and records that exact result, not the previous input', () => {
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="https://example.com/nothing" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => button(rendered!.container, t('development.xget.converter.paste_example')).click())
    expect(rendered.container.textContent).toContain('https://inkstone.test/api/development/xget/gh/microsoft/vscode/archive/refs/heads/main.zip')
    expect(history.at(-1)?.result).toContain('/gh/microsoft/vscode/archive/refs/heads/main.zip')
    const copy = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('development.xget.common.copy')}"]`,
    )
    expect(copy?.className).toContain('h-9')
    const download = rendered.container.querySelector<HTMLAnchorElement>('a[download]')
    expect(download?.getAttribute('href')).toContain(
      '/gh/microsoft/vscode/archive/refs/heads/main.zip',
    )
  })

  it('reverses an accelerated link back to its upstream address', () => {
    rendered = renderElement(
      <Harness
        initial="https://inkstone.test/api/development/xget/gh/microsoft/vscode"
        proxyBase={SETTINGS.proxy_base_url}
        history={[]}
      />,
    )
    act(() => button(rendered!.container, t('development.xget.converter.convert')).click())
    expect(rendered.container.textContent).toContain(
      t('development.xget.converter.reverse_title'),
    )
    expect(rendered.container.textContent).toContain('https://github.com/microsoft/vscode')
  })

  it('announces the connectivity test result', async () => {
    apiMocks.probeTarget.mockResolvedValue({
      platform: 'gh',
      target_url: 'https://github.com/a/b',
      ok: true,
      status: 200,
      latency_ms: 42,
      cache: 'miss',
    })
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => button(rendered!.container, t('development.xget.converter.paste_example')).click())
    await act(async () => {
      button(rendered!.container, t('development.xget.converter.test')).click()
    })
    expect(rendered.container.querySelector('[role="status"]')?.textContent).toContain('HTTP 200')
    expect(rendered.container.querySelector('[role="status"]')?.textContent).toContain('42')
  })

  it('clears a shown test result when the input changes', async () => {
    apiMocks.probeTarget.mockResolvedValue({
      platform: 'gh',
      target_url: 'https://github.com/a/b',
      ok: true,
      status: 200,
      latency_ms: 42,
      cache: 'miss',
    })
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => button(rendered!.container, t('development.xget.converter.paste_example')).click())
    await act(async () => {
      button(rendered!.container, t('development.xget.converter.test')).click()
    })
    expect(rendered.container.querySelector('[role="status"]')).not.toBeNull()

    setInput(rendered.container.querySelector<HTMLInputElement>('input')!, 'https://github.com/other/repo')
    expect(rendered.container.querySelector('[role="status"]')).toBeNull()
  })

  it('ignores a test result after the input changes', async () => {
    let resolveTest:
      | ((value: {
          platform: string
          target_url: string
          ok: boolean
          status: number
          latency_ms: number
          cache: string | null
        }) => void)
      | null = null
    apiMocks.probeTarget.mockReturnValueOnce(
      new Promise<{
        platform: string
        target_url: string
        ok: boolean
        status: number
        latency_ms: number
        cache: string | null
      }>((resolve) => {
        resolveTest = resolve
      }),
    )
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => button(rendered!.container, t('development.xget.converter.paste_example')).click())
    act(() => button(rendered!.container, t('development.xget.converter.test')).click())

    const input = rendered.container.querySelector<HTMLInputElement>('input')!
    setInput(input, 'https://github.com/other/repo/archive/main.zip')
    await act(async () => {
      resolveTest?.({ platform: 'gh', target_url: 'https://github.com/a/b', ok: true, status: 200, latency_ms: 42, cache: 'miss' })
      await Promise.resolve()
    })

    expect(rendered.container.querySelector('[role="status"]')).toBeNull()
  })

  it('reuses a history item with the value it names', () => {
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="https://example.com/nothing" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => button(rendered!.container, 'reuse').click())
    expect(rendered.container.textContent).toContain('/gh/a/b/archive/refs/heads/main.zip')
    expect(history.at(-1)?.url).toBe('https://github.com/a/b/archive/refs/heads/main.zip')
  })

  it('recomputes when the settings base URL arrives after the input', () => {
    vi.useFakeTimers()
    const history: XgetHistoryItem[] = []
    const tree = (proxyBase: string) => <Harness initial="https://github.com/a/b/archive/main.zip" proxyBase={proxyBase} history={history} />
    rendered = renderElement(tree(''))
    expect(rendered.container.textContent).not.toContain('/gh/a/b/archive/main.zip')
    rendered.rerender(tree('https://late.test/api/development/xget'))
    act(() => vi.advanceTimersByTime(260))
    expect(rendered.container.textContent).toContain('https://late.test/api/development/xget/gh/a/b/archive/main.zip')
  })

  it('debounces detection and opens the converted URL with noopener', () => {
    vi.useFakeTimers()
    const history: XgetHistoryItem[] = []
    rendered = renderElement(<Harness initial="https://github.com/a/b/archive/main.zip" proxyBase={SETTINGS.proxy_base_url} history={history} />)
    act(() => vi.advanceTimersByTime(260))
    expect(rendered.container.textContent).toContain('/gh/a/b/archive/main.zip')
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    act(() => button(rendered!.container, t('development.xget.converter.open')).click())
    expect(open).toHaveBeenCalledWith(
      'https://inkstone.test/api/development/xget/gh/a/b/archive/main.zip',
      '_blank',
      'noopener,noreferrer',
    )
    open.mockRestore()
  })
})

describe('the Xget platform badge', () => {
  it('keeps the category colour as a non-text marker and text on the theme token', () => {
    rendered = renderElement(<PlatformBadge platformKey="npm" category="package" size="sm" />)
    const badge = rendered.container.querySelector<HTMLElement>('[data-slot="platform-badge"]')!
    expect(badge.className).toContain('text-[var(--text-primary)]')
    expect(badge.style.color).toBe('')
    expect(badge.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })
})

describe('the Xget help view', () => {
  it('shows the proxy base, platform count and token state', () => {
    rendered = renderElement(
      <HelpView
        proxyBase={SETTINGS.proxy_base_url}
        hasProxyToken
        platformCount={84}
        onShowSettings={vi.fn()}
        onShowStats={vi.fn()}
      />,
    )
    expect(rendered.container.textContent).toContain(SETTINGS.proxy_base_url)
    expect(rendered.container.textContent).toContain('84')
    expect(rendered.container.textContent).toContain('X-Xget-Token')
    expect(rendered.container.textContent).toContain(t('development.xget.help.limits_title'))
  })
})

describe('the Xget settings panel', () => {
  it('saves the edited timeout and token', async () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    expect(rendered.container.textContent).toContain('X-Xget-Token')
    const timeout = rendered.container.querySelector<HTMLInputElement>('input[type="number"]')!
    setInput(timeout, '5')
    act(() => button(rendered!.container, t('development.xget.settings.save')).click())
    await act(async () => {})
    expect(apiMocks.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ timeout_seconds: 5 }))

    const token = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    setInput(token, 'xget-token-0123456789abcdef012345')
    const saves = [...rendered.container.querySelectorAll('button')].filter((entry) => entry.textContent?.includes(t('development.xget.settings.save')))
    act(() => saves.at(-1)!.click())
    await act(async () => {})
    expect(apiMocks.setToken).toHaveBeenCalledWith('xget-token-0123456789abcdef012345')
  })

  it('asks for the typed token before checking the proxy gate', async () => {
    apiMocks.testToken.mockResolvedValueOnce({
      token_configured: true,
      token_matched: false,
      gate_accepted: false,
      probe: null,
    })
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    act(() => button(rendered!.container, t('development.xget.settings.token_test')).click())
    await act(async () => {})
    expect(apiMocks.testToken).toHaveBeenCalledWith('')
    expect(rendered.container.textContent).toContain(t('development.xget.settings.token_test_empty'))
  })

  it('tests the proxy connection and reports the probe result', async () => {
    apiMocks.testToken.mockResolvedValueOnce({
      token_configured: true,
      token_matched: true,
      gate_accepted: true,
      probe: { ok: true, status: 200, latency_ms: 42 },
    })
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const token = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    setInput(token, 'typed-token-0123456789abcdef')
    act(() => button(rendered!.container, t('development.xget.settings.token_test')).click())
    await act(async () => {})
    expect(rendered.container.textContent).toContain('HTTP 200')
    expect(rendered.container.textContent).toContain('42')
  })

  it('warns when the typed token passes matching but not the proxy gate', async () => {
    apiMocks.testToken.mockResolvedValueOnce({
      token_configured: true,
      token_matched: true,
      gate_accepted: false,
      probe: null,
    })
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const token = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    setInput(token, 'typed-token-0123456789abcdef')
    act(() => button(rendered!.container, t('development.xget.settings.token_test')).click())
    await act(async () => {})
    expect(rendered.container.textContent).toContain(
      t('development.xget.settings.token_test_gate_failed'),
    )
  })

  it('warns when the typed token does not match the saved one', async () => {
    apiMocks.testToken.mockResolvedValueOnce({
      token_configured: true,
      token_matched: false,
      gate_accepted: false,
      probe: null,
    })
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const token = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    setInput(token, 'typed-token-0123456789abcdef')
    act(() => button(rendered!.container, t('development.xget.settings.token_test')).click())
    await act(async () => {})
    expect(rendered.container.textContent).toContain(
      t('development.xget.settings.token_test_mismatch'),
    )
  })

  it('reports unsaved edits to its host', () => {
    const onDirtyChange = vi.fn()
    rendered = renderElement(
      <SettingsPanel
        settings={SETTINGS}
        loading={false}
        error={null}
        onReload={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />,
    )
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    const timeout = rendered.container.querySelector<HTMLInputElement>('input[type="number"]')!
    setInput(timeout, '5')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    rendered.unmount()
    rendered = null
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('keeps unsaved engine edits when a token save reloads settings', async () => {
    const onDirtyChange = vi.fn()
    const tree = (settings: XgetSettings) => (
      <SettingsPanel
        settings={settings}
        loading={false}
        error={null}
        onReload={vi.fn(async () => undefined)}
        onDirtyChange={onDirtyChange}
      />
    )
    rendered = renderElement(tree(SETTINGS))
    const timeout = rendered.container.querySelector<HTMLInputElement>('input[type="number"]')!
    setInput(timeout, '5')
    expect(timeout.value).toBe('5')

    rendered.rerender(tree({ ...SETTINGS, has_proxy_token: true }))
    expect(rendered.container.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('5')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  })

  it('loads the owner audit log on demand', async () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    act(() => button(rendered!.container, t('development.xget.settings.audit_load')).click())
    await act(async () => {})
    expect(rendered.container.textContent).toContain(
      t('development.xget.settings.audit.token_set'),
    )
  })

  it('generates a token that meets the length and charset policy', () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const generate = button(rendered.container, t('development.xget.settings.token_generate'))
    act(() => generate.click())
    const token = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    expect(token.value.length).toBeGreaterThanOrEqual(24)
    expect(token.value).toMatch(/^[A-Za-z0-9._-]+$/)
  })

  it('does not save an empty or out-of-range number', async () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const timeout = rendered.container.querySelector<HTMLInputElement>('input[type="number"]')!
    setInput(timeout, '')
    act(() => button(rendered!.container, t('development.xget.settings.save')).click())
    await act(async () => {})
    expect(apiMocks.saveSettings).not.toHaveBeenCalled()
    expect(rendered.container.textContent).toContain(
      t('development.xget.settings.invalid_range', { min: 1, max: 120 }),
    )
  })

  it('saves the anonymous access switch', async () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const toggle = rendered.container.querySelector<HTMLButtonElement>('[role="switch"]')!
    act(() => toggle.click())
    act(() => button(rendered!.container, t('development.xget.settings.save')).click())
    await act(async () => {})
    expect(apiMocks.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ allow_anonymous: false }))
  })

  it('saves the edited rate limit', async () => {
    rendered = renderElement(
      <SettingsPanel settings={SETTINGS} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const inputs = rendered.container.querySelectorAll<HTMLInputElement>('input[type="number"]')
    setInput(inputs[5]!, '30')
    act(() => button(rendered!.container, t('development.xget.settings.save')).click())
    await act(async () => {})
    expect(apiMocks.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ rate_limit_per_minute: 30 }),
    )
  })

  it('shows a read-only notice in the display-only demo', () => {
    rendered = renderElement(
      <SettingsPanel
        settings={{ ...SETTINGS, can_manage: false, read_only: true }}
        loading={false}
        error={null}
        onReload={vi.fn(async () => undefined)}
      />,
    )
    expect(rendered.container.textContent).toContain(t('development.xget.settings.read_only'))
    expect(button(rendered.container, t('development.xget.settings.save')).disabled).toBe(true)
  })

  it('does not let a member save', () => {
    rendered = renderElement(
      <SettingsPanel settings={{ ...SETTINGS, can_manage: false }} loading={false} error={null} onReload={vi.fn(async () => undefined)} />,
    )
    const save = button(rendered.container, t('development.xget.settings.save'))
    expect(save.disabled).toBe(true)
    expect(rendered.container.textContent).toContain(t('development.xget.settings.owner_only'))
  })
})

describe('the Xget stats view', () => {
  it('renders the summary and requests the range that was clicked', async () => {
    rendered = renderElement(<StatsView />)
    await act(async () => {})
    expect(rendered.container.textContent).toContain('12')
    expect(rendered.container.textContent).toContain('91.7%')
    expect(rendered.container.textContent).toContain('80%')
    expect(rendered.container.textContent).toContain('GitHub')
    const tables = rendered.container.querySelectorAll('table')
    expect(tables.length).toBeGreaterThanOrEqual(2)
    expect(tables[0]?.textContent).toContain('2026-10-01')

    act(() => button(rendered!.container, t('development.xget.stats.range30')).click())
    await act(async () => {})
    expect(apiMocks.getStats).toHaveBeenLastCalledWith(30, 'all')
  })

  it('asks for the chosen category and links the export to the same window', async () => {
    rendered = renderElement(<StatsView />)
    await act(async () => {})
    act(() => button(rendered!.container, t('development.xget.category.package')).click())
    await act(async () => {})
    expect(apiMocks.getStats).toHaveBeenLastCalledWith(7, 'package')
    const link = [...rendered.container.querySelectorAll('a')].find((entry) =>
      entry.hasAttribute('download'),
    )
    expect(link?.getAttribute('href')).toBe(
      '/api/development/xget/stats/export?days=7&category=package',
    )
  })

  it('clears the stats after an owner confirmation', async () => {
    apiMocks.clearStats.mockResolvedValue({ cleared: true })
    rendered = renderElement(<StatsView canManage />)
    await act(async () => {})
    await act(async () => {
      button(rendered!.container, t('development.xget.stats.clear')).click()
    })
    expect(apiMocks.clearStats).toHaveBeenCalledTimes(1)
  })

  it('shows an unclassified series when the category sum is below the total', async () => {
    apiMocks.getStats.mockResolvedValueOnce({
      ...SUMMARY,
      trend: [{ day: '2026-10-01', count: 6, ok: 5 }],
      trendByCategory: [
        { day: '2026-10-01', code: 5, package: 0, linux: 0, misc: 0, ai: 0, registry: 0 },
      ],
    })
    rendered = renderElement(<StatsView />)
    await act(async () => {})
    expect(rendered.container.textContent).toContain(
      t('development.xget.stats.unknown_category'),
    )
  })

  it('shows one empty state with a browse-platform CTA', async () => {
    apiMocks.getStats.mockResolvedValueOnce({
      ...SUMMARY,
      total: 0,
      ok: 0,
      okRate: 0,
      today: 0,
      platformCount: 0,
      platforms: [],
      trend: [],
      trendByCategory: [],
    })
    const browse = vi.fn()
    rendered = renderElement(<StatsView onBrowsePlatforms={browse} />)
    await act(async () => {})
    const cta = button(rendered.container, t('development.xget.stats.empty_cta'))
    act(() => cta.click())
    expect(browse).toHaveBeenCalledTimes(1)
    expect(rendered.container.textContent).toContain(t('development.xget.stats.empty_hint'))
  })

  it('uses a readable tooltip background and index interaction', () => {
    const colors: ChartColors = {
      palette: ['#111111'],
      identities: ['#222222'],
      text: '#333333',
      grid: 'rgba(0, 0, 0, 0.08)',
    }
    const options = xgetTooltipOptions(colors)
    expect(options.backgroundColor).toBe(colors.grid)
    expect(options.backgroundColor).not.toBe(colors.text)
    expect(options.mode).toBe('index')
    expect(options.intersect).toBe(false)
  })
})
