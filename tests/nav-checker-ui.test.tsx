// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_NAV_SETTINGS,
  type NavBootstrap,
  type NavCategory,
  type NavCheckResult,
  type NavLink,
  normalizeLinkUrl,
} from '../src/shared/nav/model'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { useUi } from '../src/client/store/ui'
import { ApiError } from '../src/client/lib/api'
import { navApi } from '../src/client/features/nav/api'
import { LinkCheckerModal } from '../src/client/features/nav/NavChecker'
import { ConfirmHost, PromptHost } from '../src/client/components/overlay'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const CATEGORY = makeCategory({ id: 'cat-tools', name: 'Tools' })
const BROKEN = makeLink({ id: 'link-broken', title: 'Broken site', url: 'https://broken.example/' })
const WARNING = makeLink({ id: 'link-warning', title: 'Warning site', url: 'https://warning.example/' })
const OK = makeLink({ id: 'link-ok', title: 'Okay site', url: 'https://ok.example/' })
const SKIPPED = makeLink({ id: 'link-skipped', title: 'Private site', url: 'https://private.example/' })

const RESULTS = new Map<string, NavCheckResult>([
  [BROKEN.url, { url: BROKEN.url, status: 404, ok: false, level: 'broken', durationMs: 42, errorCode: 'http_error' }],
  [WARNING.url, { url: WARNING.url, status: 403, ok: false, level: 'warning', durationMs: 31 }],
  [OK.url, { url: OK.url, status: 200, ok: true, level: 'ok', durationMs: 18 }],
  [SKIPPED.url, { url: SKIPPED.url, status: null, ok: false, level: 'skipped', durationMs: 1, errorCode: 'blocked_target' }],
])

const BOOTSTRAP: NavBootstrap = {
  categories: [],
  links: [],
  visits: {},
  settings: DEFAULT_NAV_SETTINGS,
  webdav: { url: '', username: '', hasPassword: false },
  counts: { total: 0, byCategory: {} },
  serverTime: 1,
}

function makeCategory(overrides: { id: string; name: string } & Partial<NavCategory>): NavCategory {
  return {
    icon: 'folder',
    parentId: null,
    hasPassword: false,
    passwordMode: 'none',
    sortOrder: 0,
    createdAt: 1,
    ...overrides,
  }
}

function makeLink(overrides: { id: string; title: string; url: string } & Partial<NavLink>): NavLink {
  return {
    icon: null,
    description: null,
    categoryId: CATEGORY.id,
    tags: [],
    pinned: false,
    pinnedOrder: 0,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  }
}

function seed(links: NavLink[]): void {
  useNavStore.setState({
    status: 'ready',
    error: null,
    categories: [CATEGORY],
    links,
    visits: {},
    counts: { total: links.length, byCategory: { [CATEGORY.id]: links.length } },
    settings: DEFAULT_NAV_SETTINGS,
    sync: 'idle',
    unlocks: {},
    selectedCategory: null,
    selectedSubcategory: null,
    query: '',
  })
}

let checkSpy: ReturnType<typeof vi.spyOn>
let batchSpy: ReturnType<typeof vi.spyOn>
let bootstrapSpy: ReturnType<typeof vi.spyOn>
let rendered: RenderedElement | null = null

function click(element: Element): void {
  act(() => {
    ;(element as HTMLElement).click()
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function buttonByText(text: string, root: Element | Document = document): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === text,
  )
  if (!match) throw new Error(`No button labelled "${text}"`)
  return match
}

function buttonByLabel(label: string, root: Element | Document = document): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>('button[aria-label]')].find(
    (button) => button.getAttribute('aria-label') === label,
  )
  if (!match) throw new Error(`No button named "${label}"`)
  return match
}

function fillInput(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function lastDialog(): HTMLElement {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
  const dialog = dialogs.at(-1)
  if (!dialog) throw new Error('No dialog is open')
  return dialog
}

function mount(): { onClose: ReturnType<typeof vi.fn>; onEditLink: ReturnType<typeof vi.fn> } {
  const onClose = vi.fn()
  const onEditLink = vi.fn()
  rendered = renderElement(
    <>
      <LinkCheckerModal open onClose={onClose} onEditLink={onEditLink} />
      <ConfirmHost />
      <PromptHost />
    </>,
  )
  return { onClose, onEditLink }
}

function cacheRow(level: NavCheckResult['level'], checkedAt: number, url: string): Record<string, unknown> {
  return { url, status: 404, ok: false, level, durationMs: 12, errorCode: 'http_error', checkedAt }
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  useSession.setState({ user: { id: 'user-1' } as never })
  useUi.setState({ toasts: [] })
  checkSpy = vi.spyOn(navApi, 'check').mockImplementation(async (urls: string[]) => ({
    results: urls.map((url) => RESULTS.get(url) ?? { url, status: 200, ok: true, level: 'ok', durationMs: 10 }),
  }))
  batchSpy = vi.spyOn(navApi, 'batch').mockResolvedValue({ deleted: 0, failed: [] })
  bootstrapSpy = vi.spyOn(navApi, 'bootstrap').mockResolvedValue(BOOTSTRAP)
  seed([BROKEN, WARNING, OK, SKIPPED])
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('LinkCheckerModal', () => {
  it('scans every http link in one batch and writes the per-user cache', async () => {
    let release: (() => void) | null = null
    checkSpy.mockImplementation((urls: string[]) => new Promise((resolve) => {
      release = () => resolve({
        results: urls.map((url) => RESULTS.get(url) ?? { url, status: 200, ok: true, level: 'ok', durationMs: 10 }),
      })
    }))

    mount()

    click(buttonByText(t('nav.checker.start')))
    await flush()

    expect(checkSpy).toHaveBeenCalledTimes(1)
    expect(checkSpy.mock.calls[0]?.[0]).toEqual([BROKEN.url, WARNING.url, OK.url, SKIPPED.url])
    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0')
    expect(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuemax')).toBe('4')

    act(() => release?.())
    await flush()
    await flush()

    expect(document.querySelector('[role="progressbar"]')).toBeNull()
    expect(document.body.textContent).toContain(`${t('nav.checker.ok')} 1`)
    expect(document.body.textContent).toContain(`${t('nav.checker.warning')} 1`)
    expect(document.body.textContent).toContain(`${t('nav.checker.broken')} 1`)
    expect(document.body.textContent).toContain(t('nav.checker.error.http_error'))
    expect(buttonByText(t('nav.checker.restart'))).toBeTruthy()

    const cached = JSON.parse(window.localStorage.getItem('inkstone.nav.linkCheck.user-1') ?? '{}') as Record<string, { level: string; url: string }>
    expect(Object.keys(cached)).toHaveLength(4)
    expect(cached[BROKEN.id]?.level).toBe('broken')
    expect(cached[BROKEN.id]?.url).toBe(BROKEN.url)
    expect(cached[SKIPPED.id]?.level).toBe('skipped')
  })

  it('stores the normalized URL beside each cached verdict', async () => {
    const rawUrl = 'https://EXAMPLE.com'
    const link = makeLink({ id: 'link-normalized', title: 'Normalized', url: rawUrl })
    seed([link])
    mount()
    click(buttonByText(t('nav.checker.start')))
    await flush()
    await flush()

    const cached = JSON.parse(window.localStorage.getItem('inkstone.nav.linkCheck.user-1') ?? '{}') as Record<string, { url: string }>
    expect(cached[link.id]?.url).toBe(normalizeLinkUrl(rawUrl))
  })

  it('hands each bookmark to exactly one worker when the scan runs concurrently', async () => {
    // CHECK_BATCH is 8 and three requests stay in flight, so 20 links are three chunks. Reading the
    // shared cursor and only advancing it after the await let all three workers claim chunk 0: those
    // eight bookmarks were fetched three times, chunks 1 and 2 were never requested at all, and the
    // progress bar counted past its own total.
    const many = Array.from({ length: 20 }, (_, index) => makeLink({
      id: `link-many-${index}`, title: `Site ${index}`, url: `https://many${index}.example/`,
    }))
    seed(many)
    const requested: string[] = []
    checkSpy.mockImplementation(async (urls: string[]) => {
      requested.push(...urls)
      await new Promise((resolve) => setTimeout(resolve, 0))
      return { results: urls.map((url) => ({ url, status: 200, ok: true, level: 'ok', durationMs: 5 })) }
    })

    mount()
    click(buttonByText(t('nav.checker.start')))
    await vi.waitFor(() => expect(requested.length).toBe(20), { timeout: 10_000 })
    await flush()
    await flush()

    expect([...new Set(requested)].sort()).toEqual(many.map((link) => link.url).sort())
    expect(requested.length, 'no bookmark may be checked twice').toBe(new Set(requested).size)
    const bar = document.querySelector('[role="progressbar"]')
    if (bar) {
      const now = Number(bar.getAttribute('aria-valuenow'))
      const max = Number(bar.getAttribute('aria-valuemax'))
      expect(now, 'the progress bar cannot count past the scan it announced').toBeLessThanOrEqual(max)
    }
  })

  it('waits out a rate limit and retries the chunk it was refused on', async () => {
    // The per-minute budget is shared with the rest of the account, so a long scan does hit it. The
    // retry has to resume the same eight bookmarks: with the cursor claimed up front, a retry that
    // fell through to the next chunk would quietly leave a page of links unchecked.
    const many = Array.from({ length: 10 }, (_, index) => makeLink({
      id: `link-rate-${index}`, title: `Rate ${index}`, url: `https://rate${index}.example/`,
    }))
    seed(many)
    const requested: string[] = []
    let refusals = 0
    checkSpy.mockImplementation(async (urls: string[]) => {
      requested.push(...urls)
      if (refusals === 0) {
        refusals += 1
        throw new ApiError(429, 'too_many_attempts', t('nav.error.too_many'))
      }
      return { results: urls.map((url) => ({ url, status: 200, ok: true, level: 'ok', durationMs: 5 })) }
    })

    vi.useFakeTimers()
    try {
      mount()
      click(buttonByText(t('nav.checker.start')))
      // Step past the 20s backoff without reaching the 10-minute scan deadline, which would abort the
      // run and make the retry unobservable.
      for (let round = 0; round < 6; round += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_000)
        })
      }
    } finally {
      vi.useRealTimers()
    }
    await flush()

    expect([...new Set(requested)].sort()).toEqual(many.map((link) => link.url).sort())
    expect(requested.filter((url) => url === 'https://rate0.example/'), 'the refused chunk must be retried, not skipped').toHaveLength(2)
  })

  it('swaps a rotted bookmark icon for the initial instead of a torn image', async () => {
    const withIcon = makeLink({ id: 'link-glyph', title: 'Glyph site', url: 'https://glyph.example/', icon: 'https://glyph.example/favicon.ico' })
    seed([withIcon])
    mount()
    await flush()

    const image = [...lastDialog().querySelectorAll<HTMLImageElement>('img')].find((el) => el.src.includes('favicon.ico'))
    expect(image, 'the row should paint the bookmark icon').toBeTruthy()
    act(() => {
      image!.dispatchEvent(new Event('error'))
    })
    await flush()

    const after = [...lastDialog().querySelectorAll<HTMLImageElement>('img')].find((el) => el.src.includes('favicon.ico'))
    expect(after, 'a failed icon must leave the row, not sit there as the browser\'s broken-image glyph').toBeFalsy()
    expect(lastDialog().textContent).toContain('G')
  })

  it('filters rows and selects the visible or broken ones', async () => {
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: cacheRow('broken', Date.now(), BROKEN.url),
      [WARNING.id]: cacheRow('warning', Date.now(), WARNING.url),
      [OK.id]: cacheRow('ok', Date.now(), OK.url),
    }))
    const { onEditLink } = mount()
    await flush()

    expect(document.querySelectorAll('tbody tr')).toHaveLength(4)
    const brokenFilter = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (radio) => radio.textContent?.trim() === `${t('nav.checker.broken')} (1)`,
    )
    if (!brokenFilter) throw new Error('No broken filter')
    click(brokenFilter)
    expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(document.querySelector('tbody')?.textContent).toContain(BROKEN.title)

    click(buttonByText(t('nav.checker.select_current')))
    expect(document.body.textContent).toContain(t('nav.checker.selected', { count: 1 }))

    click(buttonByText(t('nav.checker.select_broken_count', { count: 1 })))
    expect(document.body.textContent).toContain(t('nav.checker.selected', { count: 1 }))

    click(buttonByLabel(`${t('nav.edit')} ${BROKEN.title}`))
    expect(onEditLink).toHaveBeenCalledWith(expect.objectContaining({ id: BROKEN.id }))

    click(buttonByText(t('nav.checker.clear_selection')))
    expect(document.body.textContent).not.toContain(t('nav.checker.selected', { count: 1 }))
  })

  it('deletes the broken selection through the batch endpoint after confirmation', async () => {
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: cacheRow('broken', Date.now(), BROKEN.url),
      [WARNING.id]: cacheRow('warning', Date.now(), WARNING.url),
    }))
    mount()
    await flush()

    click(buttonByText(t('nav.checker.select_broken_count', { count: 1 })))
    click(buttonByText(t('nav.checker.batch_delete')))
    click(buttonByText(t('nav.delete'), lastDialog()))
    await flush()

    expect(batchSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'delete', ids: [BROKEN.id] }), expect.any(Array))
    expect(bootstrapSpy).toHaveBeenCalled()
  })

  it('shows per-item rewrite outcomes and keeps failed rows selected', async () => {
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: cacheRow('broken', Date.now(), BROKEN.url),
      [WARNING.id]: cacheRow('warning', Date.now(), WARNING.url),
    }))
    const rewritten = { ...BROKEN, url: 'https://fixed.example/path' }
    bootstrapSpy.mockResolvedValue({
      ...BOOTSTRAP,
      categories: [CATEGORY],
      links: [rewritten, WARNING],
      counts: { total: 2, byCategory: { [CATEGORY.id]: 2 } },
    })
    batchSpy.mockResolvedValue({
      updated: [{ id: BROKEN.id, url: rewritten.url }],
      failed: [{ id: WARNING.id, error: 'invalid_url' }],
    })
    mount()
    await flush()

    click(buttonByText(t('nav.checker.select_current')))
    click(buttonByText(t('nav.checker.batch_rewrite')))
    const promptInput = lastDialog().querySelector<HTMLInputElement>('input')!
    fillInput(promptInput, 'https://fixed.example{path}')
    click(buttonByText(t('overlay.confirm'), lastDialog()))
    await flush()
    await flush()
    await flush()

    expect(document.body.textContent).toContain(t('nav.checker.batch_result'))
    expect(document.body.textContent).toContain(`${BROKEN.title}: ${rewritten.url}`)
    expect(document.body.textContent).toContain(`${WARNING.title}: ${t('nav.checker.error.invalid_url')}`)
    expect(document.body.textContent).toContain(t('nav.checker.selected', { count: 1 }))
    expect(batchSpy).toHaveBeenCalledWith({
      action: 'rewrite',
      ids: [BROKEN.id, WARNING.id, OK.id, SKIPPED.id],
      template: 'https://fixed.example{path}',
    }, expect.any(Array))
  })

  it('ignores cached results older than the 24 hour window', async () => {
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: cacheRow('broken', Date.now() - 25 * 60 * 60 * 1000, BROKEN.url),
    }))
    mount()
    await flush()

    const brokenFilter = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (radio) => radio.textContent?.trim() === `${t('nav.checker.broken')} (0)`,
    )
    expect(brokenFilter).toBeTruthy()
    expect(document.querySelectorAll('tbody tr')).toHaveLength(4)
  })

  it('renders no rows while closed', () => {
    seed(Array.from({ length: 250 }, (_, index) => makeLink({ id: `closed-${index}`, title: `Closed ${index}`, url: `https://closed-${index}.example/` })))
    rendered = renderElement(<LinkCheckerModal open={false} onClose={() => {}} onEditLink={() => {}} />)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelectorAll('tbody tr')).toHaveLength(0)
  })

  it('renders one page of rows and loads the rest on request', async () => {
    const links = Array.from({ length: 250 }, (_, index) => makeLink({ id: `page-${index}`, title: `Page ${index}`, url: `https://page-${index}.example/` }))
    seed(links)
    mount()
    await flush()

    expect(document.querySelectorAll('tbody tr')).toHaveLength(200)
    click(buttonByText(t('nav.load_more', { shown: 200, total: 250 })))
    await flush()
    expect(document.querySelectorAll('tbody tr')).toHaveLength(250)
    expect([...document.querySelectorAll('button')].some((button) => button.textContent?.includes(t('nav.load_more', { shown: 200, total: 250 })))).toBe(false)
  })

  it('announces scan progress rather than only the cancelled line', async () => {
    let release: (() => void) | null = null
    checkSpy.mockImplementation((urls: string[]) => new Promise((resolve) => {
      release = () => resolve({ results: urls.map((url) => ({ url, status: 200, ok: true, level: 'ok', durationMs: 5 })) })
    }))
    mount()
    click(buttonByText(t('nav.checker.start')))
    await flush()

    const bar = document.querySelector('[role="progressbar"]')
    expect(bar?.getAttribute('aria-valuetext')).toBe(t('nav.checker.checked', { checked: 0, total: 4 }))
    const live = document.querySelector('[role="status"][aria-live="polite"]')
    expect(live, 'progress should be announced while the scan runs').toBeTruthy()
    expect(live?.textContent).toContain(t('nav.checker.checked', { checked: 0, total: 4 }))

    act(() => release?.())
    await flush()
    await flush()
  })

  it('skips links whose cached verdict is still fresh and re-checks them only on demand', async () => {
    seed([BROKEN, WARNING])
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: { url: BROKEN.url, status: 404, ok: false, level: 'broken', durationMs: 9, checkedAt: Date.now() },
    }))
    mount()
    await flush()

    click(buttonByText(t('nav.checker.scan_stale')))
    await flush()
    expect(checkSpy).toHaveBeenCalledTimes(1)
    expect(checkSpy.mock.calls[0]?.[0]).toEqual([WARNING.url])

    click(buttonByText(t('nav.checker.restart')))
    await flush()
    expect(checkSpy).toHaveBeenCalledTimes(2)
    expect(checkSpy.mock.calls[1]?.[0]).toEqual([BROKEN.url, WARNING.url])
  })

  it('forces a fresh broken verdict through the recheck action', async () => {
    seed([BROKEN])
    mount()
    click(buttonByText(t('nav.checker.start')))
    await flush()
    await flush()
    expect(checkSpy).toHaveBeenCalledTimes(1)

    click(buttonByText(t('nav.checker.recheck_broken')))
    await flush()
    await flush()

    expect(checkSpy).toHaveBeenCalledTimes(2)
    expect(checkSpy.mock.calls[1]?.[0]).toEqual([BROKEN.url])
  })

  it('drops a cached verdict as soon as its bookmark URL changes', async () => {
    seed([BROKEN, WARNING])
    const now = Date.now()
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: cacheRow('broken', now, BROKEN.url),
      [WARNING.id]: cacheRow('warning', now, WARNING.url),
    }))
    mount()
    await flush()
    expect(document.body.textContent).toContain(`${t('nav.checker.broken')} 1`)
    click(buttonByText(t('nav.checker.select_broken_count', { count: 1 })))
    expect(buttonByText(t('nav.checker.batch_delete'))).toBeTruthy()

    const repairedUrl = 'https://repaired.example/'
    act(() => {
      useNavStore.setState((state) => ({
        links: state.links.map((link) => link.id === BROKEN.id ? { ...link, url: repairedUrl } : link),
      }))
    })
    await flush()

    expect(document.body.textContent).toContain(`${t('nav.checker.broken')} 0`)
    expect(buttonByText(t('nav.checker.select_broken_count', { count: 0 })).disabled).toBe(true)
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].some((button) => button.textContent?.trim() === t('nav.checker.batch_delete'))).toBe(false)
    const cached = JSON.parse(window.localStorage.getItem('inkstone.nav.linkCheck.user-1') ?? '{}') as Record<string, unknown>
    expect(cached[BROKEN.id]).toBeUndefined()

    click(buttonByText(t('nav.checker.scan_stale')))
    await flush()
    expect(checkSpy.mock.calls[0]?.[0]).toEqual([repairedUrl])
  })

  it('does not apply an in-flight verdict to a bookmark whose URL changed', async () => {
    seed([BROKEN])
    let release: ((value: { results: NavCheckResult[] }) => void) | null = null
    checkSpy.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    mount()
    click(buttonByLabel(`${t('nav.retry')} ${BROKEN.title}`))
    await flush()

    act(() => {
      useNavStore.setState((state) => ({
        links: state.links.map((link) => link.id === BROKEN.id ? { ...link, url: 'https://repaired.example/' } : link),
      }))
    })
    await flush()
    act(() => release?.({ results: [RESULTS.get(BROKEN.url)!] }))
    await flush()
    await flush()

    expect(document.body.textContent).toContain(`${t('nav.checker.broken')} 0`)
    const cached = JSON.parse(window.localStorage.getItem('inkstone.nav.linkCheck.user-1') ?? '{}') as Record<string, unknown>
    expect(cached[BROKEN.id]).toBeUndefined()
  })

  it('re-checks a skipped verdict instead of treating it as an answer', async () => {
    // `skipped` means the checker's own resolver could not answer, which says nothing about the
    // bookmark. Caching it as a verdict would freeze a whole library at "unknown" after one outage,
    // with neither rescan button willing to try again.
    seed([BROKEN, WARNING])
    const now = Date.now()
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: { url: BROKEN.url, status: null, ok: false, level: 'skipped', durationMs: 3, errorCode: 'dns_unavailable', checkedAt: now },
      [WARNING.id]: { url: WARNING.url, status: 403, ok: false, level: 'warning', durationMs: 9, checkedAt: now },
    }))
    mount()
    await flush()

    click(buttonByText(t('nav.checker.scan_stale')))
    await flush()
    expect(checkSpy).toHaveBeenCalledTimes(1)
    expect(checkSpy.mock.calls[0]?.[0]).toEqual([BROKEN.url])
  })

  it('offers the skipped filter only once something has actually been skipped', async () => {
    const skipped = makeLink({ id: 'link-skip-only', title: 'Skip me', url: 'https://skip.example/' })
    seed([OK, skipped])
    checkSpy.mockResolvedValue({
      results: [
        { url: OK.url, status: 200, ok: true, level: 'ok', durationMs: 8 },
        { url: skipped.url, status: null, ok: false, level: 'skipped', durationMs: 2, errorCode: 'dns_unavailable' },
      ],
    })

    mount()
    click(buttonByText(t('nav.checker.start')))
    await flush()
    await flush()

    const segments = [...lastDialog().querySelectorAll('[role="radio"]')].map((el) => el.textContent?.trim())
    expect(segments).toContain(`${t('nav.checker.skipped')} (1)`)
    expect(segments).toContain(`${t('nav.checker.ok')} (1)`)

    click(buttonByText(`${t('nav.checker.skipped')} (1)`, lastDialog()))
    await flush()
    // jsdom has no innerText, and the row prints its url, which is what distinguishes them here.
    const visible = lastDialog().textContent ?? ''
    expect(visible.includes(skipped.url), 'the skipped filter must show only what was skipped').toBe(true)
    expect(visible.includes(OK.url)).toBe(false)
    expect(lastDialog().textContent).toContain(t('nav.checker.error.dns_unavailable'))
  })

  it('says so when everything already has a recent verdict', async () => {
    seed([BROKEN, WARNING])
    const now = Date.now()
    window.localStorage.setItem('inkstone.nav.linkCheck.user-1', JSON.stringify({
      [BROKEN.id]: { url: BROKEN.url, status: 404, ok: false, level: 'broken', durationMs: 9, checkedAt: now },
      [WARNING.id]: { url: WARNING.url, status: 403, ok: false, level: 'warning', durationMs: 9, checkedAt: now },
    }))
    mount()
    await flush()

    click(buttonByText(t('nav.checker.scan_stale')))
    await flush()
    expect(checkSpy).not.toHaveBeenCalled()
    expect(useUi.getState().toasts.map((toast) => toast.title)).toContain(t('nav.checker.all_fresh'))
  })

  it('renders the rows once rather than a table and a list side by side', async () => {
    seed([BROKEN, WARNING, OK])
    mount()
    await flush()
    const dialog = lastDialog()
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(3)
    expect(dialog.querySelectorAll('ul li')).toHaveLength(0)
  })

  it('selects the rendered page unless asked for every filtered result', async () => {
    const links = Array.from({ length: 250 }, (_, index) => makeLink({ id: `select-${index}`, title: `Select ${index}`, url: `https://select-${index}.example/` }))
    seed(links)
    mount()
    await flush()

    click(buttonByText(t('nav.checker.select_current')))
    expect(document.body.textContent).toContain(t('nav.checker.selected', { count: 200 }))
    click(buttonByText(t('nav.checker.clear_selection')))
    click(buttonByText(t('nav.checker.select_all_results', { count: 250 })))
    expect(document.body.textContent).toContain(t('nav.checker.selected', { count: 250 }))
  })

  it('writes the result cache once for a large scan instead of once per batch', async () => {
    const links = Array.from({ length: 600 }, (_, index) => makeLink({ id: `cache-${index}`, title: `Cache ${index}`, url: `https://cache-${index}.example/` }))
    seed(links)
    const writeSpy = vi.spyOn(Storage.prototype, 'setItem')
    checkSpy.mockImplementation(async (urls: string[]) => ({
      results: urls.map((url) => ({ url, status: 200, ok: true, level: 'ok' as const, durationMs: 1 })),
    }))
    mount()
    await flush()
    click(buttonByText(t('nav.checker.start')))
    await new Promise((resolve) => setTimeout(resolve, 500))
    await flush()

    const cacheWrites = writeSpy.mock.calls.filter(([key]) => String(key).startsWith('inkstone.nav.linkCheck.')).length
    expect(cacheWrites).toBeLessThanOrEqual(2)
    expect(document.body.textContent).toContain(`${t('nav.checker.ok')} 600`)
  })

  it('chunks bulk actions over the request limit', async () => {
    const links = Array.from({ length: 600 }, (_, index) => makeLink({ id: `bulk-${index}`, title: `Bulk ${index}`, url: `https://bulk-${index}.example/` }))
    seed(links)
    mount()
    await flush()

    click(buttonByText(t('nav.checker.select_all_results', { count: 600 })))
    click(buttonByText(t('nav.checker.batch_delete')))
    click(buttonByText(t('nav.delete'), lastDialog()))
    await flush()

    const calls = (batchSpy.mock.calls as Array<[{ ids: string[] }]>).map(([body]) => body.ids.length)
    expect(calls).toEqual([500, 100])
  })
})
