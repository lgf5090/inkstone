// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, installTestGlobals } from '../src/client/lib/test-render'
import { TextCompareView } from '../src/client/features/tools/compare/text/TextCompareView'
import { OptionsPanel } from '../src/client/features/tools/compare/text/OptionsPanel'
import { DirectoryCompareView } from '../src/client/features/tools/compare/folders/DirectoryCompareView'
import { ProjectsView } from '../src/client/features/tools/compare/projects/ProjectsView'
import { StatsView } from '../src/client/features/tools/compare/stats/StatsView'
import { useCompareStore, EMPTY_SIDE } from '../src/client/features/tools/compare/store'
import { useUi } from '../src/client/store/ui'
import { DEFAULT_TEXT_OPTIONS, PROJECT_LIMITS, TEXT_LIMITS, type CompareProject, type CompareProjectListItem, type CompareStats } from '../src/shared/tools/compare/types'
import { optionsFitsStorage, summaryFitsStorage } from '../src/shared/tools/compare/schemas'

function resetStore() {
  useCompareStore.setState({
    left: { ...EMPTY_SIDE },
    right: { ...EMPTY_SIDE },
    options: DEFAULT_TEXT_OPTIONS,
    mode: 'side_by_side',
    collapseUnchanged: true,
    wrapLines: false,
    language: 'auto',
    pendingImages: null,
    kind: 'text',
  })
  useUi.setState({ toasts: [] })
}

function installFileStream(): void {
  const proto = File.prototype as unknown as { stream?: () => ReadableStream<Uint8Array> }
  if (typeof proto.stream === 'function') return
  proto.stream = function stream(this: File): ReadableStream<Uint8Array> {
    let sent = false
    const file = this
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          controller.close()
          return
        }
        sent = true
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (bytes.length) controller.enqueue(bytes)
        controller.close()
      },
    })
  }
}

/** Drives a controlled input through the setter React tracks, then fires the event it listens to. */
function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function chooseFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function fileInput(root: HTMLElement, label: string): HTMLInputElement {
  const input = root.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${label}"]`)
  if (!input) throw new Error(`missing file input ${label}`)
  return input
}

function sideSection(root: HTMLElement, side: 'left' | 'right'): HTMLElement {
  const label = t(side === 'left' ? 'tools.compare.text.left' : 'tools.compare.text.right')
  const section = root.querySelector<HTMLElement>(`section[aria-label="${label}"]`)
  if (!section) throw new Error(`missing section ${label}`)
  return section
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((candidate) => candidate.textContent?.trim() === text)
  if (!button) throw new Error(`missing button ${text}`)
  return button
}

async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('waitFor timed out')
    await settle(15)
  }
}

function utf16leBytes(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(2 + text.length * 2)
  bytes[0] = 0xff
  bytes[1] = 0xfe
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    bytes[2 + index * 2] = code & 0xff
    bytes[3 + index * 2] = code >> 8
  }
  return bytes
}

function directoryFile(path: string, content: string): File {
  const file = new File([content], path.split('/').pop()!, { type: 'text/plain' })
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function projectItem(overrides: Partial<CompareProjectListItem> = {}): CompareProjectListItem {
  return {
    id: 1,
    name: 'Saved one',
    kind: 'text',
    left_label: 'a.txt',
    right_label: 'b.txt',
    summary: { added: 1, removed: 0, changed: 0 },
    left_filename: 'a.txt',
    right_filename: 'b.txt',
    share_slug: null,
    share_expires_at: null,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  }
}

beforeEach(async () => {
  installTestGlobals()
  installFileStream()
  await initI18n()
  resetStore()
  window.innerWidth = 1280
  window.innerHeight = 800
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ recorded: true })))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('TextCompareView smoke, worker and narrow layout (T-28, T-32)', () => {
  it('renders a side by side diff and hunk navigation', () => {
    useCompareStore.setState({
      left: { text: 'one\ntwo\nthree\n', name: 'a.txt', bytes: 14, encoding: 'utf-8', loaded: true },
      right: { text: 'one\nTWO\nthree\n', name: 'b.txt', bytes: 14, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    expect(view.container.textContent).toContain(t('tools.compare.stats.changed'))
    expect(view.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent).toMatch(/1 \/ 1/)
    expect(view.container.querySelector('[data-testid="compare-merge-host"]')).not.toBeNull()
    view.unmount()
  })

  it('shows the error state instead of spinning forever when Worker construction throws', () => {
    vi.stubGlobal('Worker', class {
      constructor() { throw new Error('worker blocked') }
    })
    const big = 'a'.repeat(Math.ceil(TEXT_LIMITS.workerBytes / 3))
    useCompareStore.setState({
      left: { text: big, name: 'a.txt', bytes: big.length, encoding: 'utf-8', loaded: true },
      right: { text: big + 'b', name: 'b.txt', bytes: big.length + 1, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('diff-failed')
    view.unmount()
  })

  it('defaults to inline on a narrow viewport and hides side by side tab', () => {
    window.innerWidth = 375
    window.innerHeight = 667
    useCompareStore.setState({
      left: { text: 'a\n', name: 'a.txt', bytes: 2, encoding: 'utf-8', loaded: true },
      right: { text: 'b\n', name: 'b.txt', bytes: 2, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    expect(view.container.textContent).not.toContain(t('tools.compare.view.side_by_side'))
    expect(view.container.textContent).toContain(t('tools.compare.view.inline'))
    act(() => {
      useCompareStore.getState().setMode('side_by_side')
    })
    expect(view.container.textContent).not.toContain(t('tools.compare.view.side_by_side'))
    view.unmount()
  })
})

describe('TextCompareView encodings and pending files (T-23, T-24)', () => {
  it('decodes a UTF-16LE BOM file and compares it without calling it binary', async () => {
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const wide = new File([utf16leBytes('a\nb\n')], 'wide.txt', { type: 'text/plain' })
    const narrow = new File(['a\nc\n'], 'plain.txt', { type: 'text/plain' })
    chooseFile(fileInput(view.container, t('tools.compare.text.left')), wide)
    chooseFile(fileInput(view.container, t('tools.compare.text.right')), narrow)
    await waitFor(() => useCompareStore.getState().left.loaded && useCompareStore.getState().right.loaded)
    expect(useCompareStore.getState().left).toMatchObject({ text: 'a\nb\n', encoding: 'utf-16le', loaded: true })
    await waitFor(() => view.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent === '1 / 1')
    expect(view.container.textContent).not.toContain(t('tools.compare.text.encoding_binary'))
    view.unmount()
  })

  it('asks for a decoder on ambiguous GBK bytes and retries with the chosen encoding', async () => {
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const gbk = new File([new Uint8Array([0xc4, 0xe3, 0xba, 0xc3])], 'gbk.txt', { type: 'text/plain' })
    chooseFile(fileInput(view.container, t('tools.compare.text.left')), gbk)
    await waitFor(() => Boolean(sideSection(view.container, 'left').querySelector('[role="alert"]')))
    const left = sideSection(view.container, 'left')
    expect(left.textContent).toContain(t('tools.compare.text.encoding_unknown'))
    act(() => { buttonByText(left, 'GBK').click() })
    await waitFor(() => useCompareStore.getState().left.loaded)
    expect(useCompareStore.getState().left).toMatchObject({ text: '你好', encoding: 'gbk' })
    expect(sideSection(view.container, 'left').querySelector('[role="alert"]')).toBeNull()
    view.unmount()
  })

  it('offers manual encoding choices after a binary warning and opens with an explicit decoder', async () => {
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const controlBytes = new File([new Uint8Array([0x01, 0x02, 0x03, 0x61])], 'odd.txt', { type: 'text/plain' })
    chooseFile(fileInput(view.container, t('tools.compare.text.left')), controlBytes)
    await waitFor(() => Boolean(sideSection(view.container, 'left').querySelector('[role="alert"]')))
    const left = sideSection(view.container, 'left')
    expect(left.textContent).toContain(t('tools.compare.text.encoding_binary'))
    act(() => { buttonByText(left, 'UTF-8').click() })
    await waitFor(() => useCompareStore.getState().left.loaded)
    expect(useCompareStore.getState().left.text).toBe('\x01\x02\x03a')
    expect(useCompareStore.getState().left.encoding).toBe('utf-8')
    view.unmount()
  })

  it('keeps a pending file per side so loading the other side never overwrites it', async () => {
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const leftFile = new File([new Uint8Array([0xc4, 0xe3])], 'left-gbk.txt', { type: 'text/plain' })
    const rightFile = new File([new Uint8Array([0xba, 0xc3])], 'right-gbk.txt', { type: 'text/plain' })
    chooseFile(fileInput(view.container, t('tools.compare.text.left')), leftFile)
    chooseFile(fileInput(view.container, t('tools.compare.text.right')), rightFile)
    await waitFor(() => Boolean(sideSection(view.container, 'left').querySelector('[role="alert"]')) && Boolean(sideSection(view.container, 'right').querySelector('[role="alert"]')))
    act(() => { buttonByText(sideSection(view.container, 'left'), 'GBK').click() })
    await waitFor(() => useCompareStore.getState().left.loaded)
    expect(useCompareStore.getState().left.text).toBe('你')
    expect(sideSection(view.container, 'right').querySelector('[role="alert"]')).not.toBeNull()
    expect(useCompareStore.getState().right.loaded).toBe(false)
    act(() => { buttonByText(sideSection(view.container, 'right'), 'GBK').click() })
    await waitFor(() => useCompareStore.getState().right.loaded)
    expect(useCompareStore.getState().right.text).toBe('好')
    view.unmount()
  })
})

describe('TextCompareView comparison behaviour (T-25, T-26, T-27 paste)', () => {
  it('keeps CRLF differences visible when ignoreLineEndings is off and navigates hunks with F7/F8 and Ctrl+Shift+D', async () => {
    useCompareStore.setState({
      options: { ...DEFAULT_TEXT_OPTIONS, ignoreLineEndings: false },
      left: { text: 'a\r\nb\r\n', name: 'crlf.txt', bytes: 6, encoding: 'utf-8', loaded: true },
      right: { text: 'a\nb\n', name: 'lf.txt', bytes: 4, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    await waitFor(() => Boolean(view.container.querySelector('[data-testid="compare-hunk-position"]')) && view.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent !== '0 / 0')
    const root = view.container.firstElementChild as HTMLElement
    act(() => {
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true, bubbles: true }))
    })
    expect(useUi.getState().toasts.at(-1)?.title).toBe(t('tools.compare.text.selected_all'))
    view.unmount()

    const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)
    const rightLines = [...lines]
    rightLines[0] = 'LINE 1'
    rightLines[19] = 'LINE 20'
    resetStore()
    useCompareStore.setState({
      left: { text: `${lines.join('\n')}\n`, name: 'a.txt', bytes: 140, encoding: 'utf-8', loaded: true },
      right: { text: `${rightLines.join('\n')}\n`, name: 'b.txt', bytes: 142, encoding: 'utf-8', loaded: true },
    })
    const nav = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const position = () => nav.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent
    await waitFor(() => position() === '1 / 2')
    const navRoot = nav.container.firstElementChild as HTMLElement
    act(() => { navRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true })) })
    expect(position()).toBe('2 / 2')
    act(() => { navRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', bubbles: true })) })
    expect(position()).toBe('1 / 2')
    act(() => { buttonByText(nav.container, 'F8').click() })
    expect(position()).toBe('2 / 2')
    nav.unmount()

    resetStore()
    useCompareStore.setState({
      left: { text: 'a\nc\n', name: 'a.txt', bytes: 4, encoding: 'utf-8', loaded: true },
      right: { text: 'a\nb\nc\n', name: 'b.txt', bytes: 6, encoding: 'utf-8', loaded: true },
    })
    const insertion = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    await waitFor(() => insertion.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent === '1 / 1')
    const insertRoot = insertion.container.firstElementChild as HTMLElement
    act(() => { insertRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'F8', bubbles: true })) })
    expect(insertion.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent).toBe('1 / 1')
    insertion.unmount()
  })

  it('compares an empty document and clearing one side leaves a loaded empty document', async () => {
    useCompareStore.setState({
      left: { text: '', name: 'empty.txt', bytes: 0, encoding: 'utf-8', loaded: true },
      right: { text: 'a\nb\n', name: 'b.txt', bytes: 4, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    expect(view.container.textContent).not.toContain(t('tools.compare.text.need_both'))
    expect(view.container.textContent).toContain(t('tools.compare.stats.added'))
    view.unmount()

    resetStore()
    useCompareStore.setState({
      left: { text: 'a\nb\n', name: 'a.txt', bytes: 4, encoding: 'utf-8', loaded: true },
      right: { text: 'a\n', name: 'b.txt', bytes: 2, encoding: 'utf-8', loaded: true },
    })
    const cleared = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const clearButton = sideSection(cleared.container, 'left').querySelector<HTMLButtonElement>(`button[aria-label="${t('tools.compare.text.clear')}"]`)
    expect(clearButton).not.toBeNull()
    act(() => { clearButton!.click() })
    expect(useCompareStore.getState().left).toMatchObject({ text: '', loaded: true })
    await waitFor(() => cleared.container.querySelector('[data-testid="compare-hunk-position"]')?.textContent === '1 / 1')
    expect(cleared.container.textContent).not.toContain(t('tools.compare.text.need_both'))
    cleared.unmount()
  })

  it('rejects a pasted document over the byte limit with a toast', async () => {
    useCompareStore.setState({
      left: { text: 'a', name: 'a.txt', bytes: 1, encoding: 'utf-8', loaded: true },
      right: { text: 'b', name: 'b.txt', bytes: 1, encoding: 'utf-8', loaded: true },
    })
    const view = renderElement(<TextCompareView onShowShortcuts={() => {}} />)
    const rightSection = sideSection(view.container, 'right')
    const textarea = rightSection.querySelector<HTMLTextAreaElement>('textarea')!
    const huge = '中'.repeat(Math.ceil(TEXT_LIMITS.maxBytes / 3) + 5)
    act(() => { setNativeValue(textarea, huge) })
    expect(useCompareStore.getState().right.text).toBe('b')
    expect(useUi.getState().toasts.at(-1)?.title).toBe(t('tools.compare.text.too_large_paste'))
    view.unmount()
  })
})

describe('OptionsPanel (T-27)', () => {
  function Harness() {
    const options = useCompareStore((state) => state.options)
    const setOptions = useCompareStore((state) => state.setOptions)
    const resetOptions = useCompareStore((state) => state.resetOptions)
    return <OptionsPanel options={options} onChange={setOptions} onReset={resetOptions} />
  }

  it('commits valid ranges, rejects invalid ranges, shows regex reasons and resets drafts', () => {
    const view = renderElement(<Harness />)
    const box = (label: string) => view.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    const from = box(`${t('tools.compare.text.left')} ${t('tools.compare.option.range_from')}`)
    const to = box(`${t('tools.compare.text.left')} ${t('tools.compare.option.range_to')}`)
    act(() => { setNativeValue(from, '3') })
    act(() => { setNativeValue(to, '10') })
    act(() => { to.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(useCompareStore.getState().options.leftRange).toEqual({ from: 3, to: 10 })

    act(() => { setNativeValue(to, '2') })
    act(() => { to.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(view.container.textContent).toContain(t('tools.compare.option.range_invalid'))
    expect(useCompareStore.getState().options.leftRange).toEqual({ from: 3, to: 10 })

    const regex = box(t('tools.compare.option.ignore_regex'))
    act(() => { setNativeValue(regex, '[') })
    expect(view.container.textContent).toContain(t('tools.compare.option.regex_syntax'))
    expect(useCompareStore.getState().options.ignoreRegex).toBe('')
    act(() => { setNativeValue(regex, '(a+)+$') })
    expect(view.container.textContent).toContain(t('tools.compare.option.regex_unsafe'))
    expect(useCompareStore.getState().options.ignoreRegex).toBe('')
    act(() => { setNativeValue(regex, 'x+') })
    expect(useCompareStore.getState().options.ignoreRegex).toBe('x+')

    act(() => { buttonByText(view.container, t('tools.compare.option.reset')).click() })
    expect(useCompareStore.getState().options).toEqual(DEFAULT_TEXT_OPTIONS)
    expect(regex.value).toBe('')
    expect(from.value).toBe('')
    expect(to.value).toBe('')

    // A draft typed against already-default options must also be cleared by Reset.
    act(() => { setNativeValue(regex, 'draft') })
    act(() => { setNativeValue(from, '3') })
    act(() => { buttonByText(view.container, t('tools.compare.option.reset')).click() })
    expect(regex.value).toBe('')
    expect(from.value).toBe('')
    view.unmount()
  })
})

describe('ProjectsView and StatsView (T-29)', () => {
  it('debounces search, ignores stale responses, loads the next page and revokes detail blob URLs', async () => {
    const calls: string[] = []
    let releaseFirstSearch: ((response: Response) => void) | null = null
    let releaseSecondSearch: ((response: Response) => void) | null = null
    const initial = [projectItem({ id: 1, name: 'First' })]
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (url.includes('/projects?')) {
        const parsed = new URL(url, 'http://localhost')
        const search = parsed.searchParams.get('search')
        const offset = Number(parsed.searchParams.get('offset') ?? '0')
        if (search === 'first') return new Promise<Response>((resolve) => { releaseFirstSearch = resolve })
        if (search === 'second') return new Promise<Response>((resolve) => { releaseSecondSearch = resolve })
        if (offset === 50) {
          return jsonResponse({ items: Array.from({ length: 10 }, (_, index) => projectItem({ id: 60 + index, name: `More ${index}` })), total: 60 })
        }
        return jsonResponse({
          items: offset === 0
            ? Array.from({ length: 50 }, (_, index) => projectItem({ id: index + 1, name: `Page ${index}` }))
            : initial,
          total: 60,
        })
      }
      if (url.endsWith('/projects/1')) {
        return jsonResponse({
          id: 1,
          name: 'Image project',
          kind: 'image',
          left_label: 'L.png',
          right_label: 'R.png',
          options: DEFAULT_TEXT_OPTIONS,
          summary: { image: { width: 2, height: 2, differing: 1, total: 4, sizeMismatch: true } },
          left_asset: { id: 'la', kind: 'image', filename: 'L.png', mime: 'image/png', size: 4, encoding: null, sha256: null, created_at: 1 },
          right_asset: { id: 'ra', kind: 'image', filename: 'R.png', mime: 'image/png', size: 4, encoding: null, sha256: null, created_at: 1 },
          share_slug: null,
          share_expires_at: null,
          created_at: 1,
          updated_at: 2,
        } satisfies CompareProject)
      }
      if (url.includes('/assets/') && url.endsWith('/content')) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })
      }
      return jsonResponse({ recorded: true })
    }))
    const OriginalURL = globalThis.URL
    const createObjectURL = vi.fn((blob: Blob) => `blob:${blob.size}`)
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends OriginalURL {}, { createObjectURL, revokeObjectURL }))

    const view = renderElement(<ProjectsView onOpenText={() => {}} />)
    await waitFor(() => view.container.textContent?.includes('Page 0'))
    expect(calls.filter((url) => url.includes('/projects?')).length).toBe(1)
    const search = view.container.querySelector<HTMLInputElement>(`input[aria-label="${t('tools.compare.projects.search_placeholder')}"]`)!
    act(() => { setNativeValue(search, 'first') })
    await settle(60)
    expect(calls.filter((url) => url.includes('search=first')).length).toBe(0)
    await waitFor(() => calls.some((url) => url.includes('search=first')), 800)
    act(() => { setNativeValue(search, 'second') })
    await waitFor(() => calls.some((url) => url.includes('search=second')), 800)
    act(() => { releaseSecondSearch!(jsonResponse({ items: [projectItem({ id: 2, name: 'Second result' })], total: 1 })) })
    await waitFor(() => view.container.textContent?.includes('Second result'))
    act(() => { releaseFirstSearch!(jsonResponse({ items: [projectItem({ id: 3, name: 'Stale result' })], total: 1 })) })
    await settle(40)
    expect(view.container.textContent).not.toContain('Stale result')

    // Clearing search returns to the first page and Load more appends the next 10 of 60.
    const beforeClear = calls.length
    act(() => { setNativeValue(search, '') })
    await waitFor(() => calls.slice(beforeClear).some((url) => url.includes('/projects?') && !url.includes('search=')) && view.container.textContent?.includes('Page 0') === true, 800)
    const more = await waitForButton(view.container, t('tools.compare.projects.load_more'))
    act(() => { more.click() })
    await waitFor(() => view.container.textContent?.includes('More 9'))
    expect(calls.some((url) => url.includes('offset=50'))).toBe(true)

    // Open an image project and close it: the temporary blob URLs are revoked.
    view.unmount()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/projects?')) return jsonResponse({ items: [projectItem({ id: 1, name: 'Image project', kind: 'image' })], total: 1 })
      if (url.endsWith('/projects/1')) {
        return jsonResponse({
          id: 1,
          name: 'Image project',
          kind: 'image',
          left_label: 'L.png',
          right_label: 'R.png',
          options: {},
          summary: { image: { width: 2, height: 2, differing: 1, total: 4 } },
          left_asset: { id: 'la', kind: 'image', filename: 'L.png', mime: 'image/png', size: 4, encoding: null, sha256: null, created_at: 1 },
          right_asset: { id: 'ra', kind: 'image', filename: 'R.png', mime: 'image/png', size: 4, encoding: null, sha256: null, created_at: 1 },
          share_slug: null,
          share_expires_at: null,
          created_at: 1,
          updated_at: 2,
        })
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })
    }))
    const detailView = renderElement(<ProjectsView onOpenText={() => {}} />)
    await waitFor(() => detailView.container.textContent?.includes('Image project'))
    const open = detailView.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('tools.compare.projects.open')}"]`)!
    act(() => { open.click() })
    await waitFor(() => Boolean(document.querySelector('[role="dialog"] img')))
    expect(createObjectURL).toHaveBeenCalled()
    const close = document.querySelector<HTMLButtonElement>(`[role="dialog"] button[aria-label="${t('common.close')}"]`)!
    act(() => { close.click() })
    expect(revokeObjectURL).toHaveBeenCalled()
    detailView.unmount()
  })

  it('renders 90-day stats with identical rate and average duration', async () => {
    const stats: CompareStats = {
      range: '90d',
      total: 4,
      identical: 1,
      byKind: { text: 2, image: 1, binary: 1, dir: 0 },
      averageChangedLines: 3,
      averageDurationMs: 1500,
      topExtensions: [{ ext: 'ts', count: 2 }],
      trend: [{ day: '2026-12-22', count: 2 }, { day: '2026-12-23', count: 2 }],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      expect(url).toContain('/stats?range=')
      return jsonResponse(stats)
    })
    vi.stubGlobal('fetch', fetchMock)
    const view = renderElement(<StatsView />)
    await waitFor(() => view.container.textContent?.includes('25%'))
    expect(view.container.textContent).toContain('1.5 s')
    expect(view.container.querySelector('table caption')?.textContent).toBe(t('tools.compare.stats.trend_table'))
    act(() => { buttonByText(view.container, t('tools.compare.stats.range.90d')).click() })
    await waitFor(() => fetchMock.mock.calls.some(([input]) => String(input).includes('range=90d')))
    view.unmount()
  })
})

async function waitForButton(root: HTMLElement, text: string): Promise<HTMLButtonElement> {
  await waitFor(() => Array.from(root.querySelectorAll('button')).some((button) => button.textContent?.trim() === text))
  return buttonByText(root, text)
}

describe('DirectoryCompareView (T-30)', () => {
  it('hides identical rows, expands and collapses, and drills into a text file', async () => {
    const opened: string[] = []
    const view = renderElement(<DirectoryCompareView onOpenText={() => opened.push('text')} />)
    const sections = Array.from(view.container.querySelectorAll<HTMLElement>('section[aria-label]'))
    const leftSection = sections.find((section) => section.getAttribute('aria-label') === t('tools.compare.text.left'))!
    const rightSection = sections.find((section) => section.getAttribute('aria-label') === t('tools.compare.text.right'))!
    // A FileList can carry several entries; the picker helper reads all of them.
    Object.defineProperty(leftSection.querySelector<HTMLInputElement>('input[type="file"]')!, 'files', {
      configurable: true,
      value: [
        directoryFile('docs/same.txt', 'same\n'),
        directoryFile('docs/a.txt', 'left A\n'),
        directoryFile('docs/sub/b.txt', 'left B\n'),
      ],
    })
    act(() => { leftSection.querySelector<HTMLInputElement>('input[type="file"]')!.dispatchEvent(new Event('change', { bubbles: true })) })
    Object.defineProperty(rightSection.querySelector<HTMLInputElement>('input[type="file"]')!, 'files', {
      configurable: true,
      value: [
        directoryFile('docs/same.txt', 'same\n'),
        directoryFile('docs/a.txt', 'right A\n'),
        directoryFile('docs/sub/b.txt', 'right B\n'),
        directoryFile('docs/only.txt', 'extra\n'),
      ],
    })
    act(() => { rightSection.querySelector<HTMLInputElement>('input[type="file"]')!.dispatchEvent(new Event('change', { bubbles: true })) })
    await waitFor(() => Boolean(view.container.querySelector('[role="tree"]')))
    expect(view.container.textContent).toContain('same.txt')
    expect(view.container.textContent).toContain(t('tools.compare.dir.different'))

    act(() => { buttonByText(view.container, t('tools.compare.dir.hide_same')).click() })
    expect(view.container.textContent).not.toContain('same.txt')
    expect(view.container.textContent).toContain('a.txt')

    act(() => { buttonByText(view.container, t('tools.compare.dir.expand_all')).click() })
    expect(view.container.textContent).toContain('b.txt')
    act(() => { buttonByText(view.container, t('tools.compare.dir.collapse_all')).click() })
    expect(view.container.textContent).not.toContain('b.txt')
    act(() => { buttonByText(view.container, t('tools.compare.dir.expand_all')).click() })
    await waitFor(() => view.container.textContent?.includes('b.txt') === true)

    const row = Array.from(view.container.querySelectorAll<HTMLElement>('[role="treeitem"]')).find((candidate) => candidate.textContent?.includes('a.txt'))
    expect(row).toBeTruthy()
    act(() => { row!.click() })
    await waitFor(() => opened.length === 1)
    expect(useCompareStore.getState().left.text).toBe('left A\n')
    expect(useCompareStore.getState().right.text).toBe('right A\n')
    view.unmount()
  })
})

describe('schema storage budgets (T-14)', () => {
  it('rejects options and summaries beyond their JSON budgets', () => {
    expect(optionsFitsStorage(DEFAULT_TEXT_OPTIONS)).toBe(true)
    expect(optionsFitsStorage({ ...DEFAULT_TEXT_OPTIONS, ignoreRegex: 'x'.repeat(PROJECT_LIMITS.optionsJson + 10) })).toBe(false)
    expect(summaryFitsStorage({ note: 'n'.repeat(2000) })).toBe(true)
    expect(summaryFitsStorage({ note: 'n'.repeat(PROJECT_LIMITS.summaryJson + 10) })).toBe(false)
  })
})

