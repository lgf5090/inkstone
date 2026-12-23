// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { downloadTextFile } from '../../../lib/export-note'
import { installTestGlobals, renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { YouTubeSubscriptionTransferModal } from './YouTubeSubscriptionTransferModal'
import { youtubeChannelFeedUrl, type YouTubeSubscriptionTransferImportOutcome } from './subscription-transfer'

vi.mock('../../../lib/export-note', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/export-note')>()
  return { ...actual, downloadTextFile: vi.fn() }
})

const A = `UC${'a'.repeat(22)}`
const B = `UC${'b'.repeat(22)}`
const C = `UC${'c'.repeat(22)}`

let rendered: RenderedElement | null = null

beforeAll(async () => {
  installTestGlobals()
  await initI18n()
})

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => { rendered?.unmount() })
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!found) throw new Error('Transfer dialog was not rendered')
  return found
}

function button(label: string): HTMLButtonElement {
  const found = [...dialog().querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => entry.textContent?.trim() === label)
  if (!found) throw new Error(`Button not found: ${label}`)
  return found
}

async function click(label: string): Promise<void> {
  await act(async () => { button(label).click() })
}

async function chooseFile(file: File): Promise<void> {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')
  if (!input) throw new Error('File input not found')
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function renderModal(
  onImport: (channels: readonly { id: string, title: string, url: string }[], onProgress?: (completed: number, total: number) => void) => Promise<readonly YouTubeSubscriptionTransferImportOutcome[]> = async () => [],
  options: { existingChannelIds?: ReadonlySet<string>; remainingChannelSlots?: number } = {},
): { onClose: ReturnType<typeof vi.fn>, onImport: typeof onImport } {
  const onClose = vi.fn()
  rendered = renderElement(
    <YouTubeSubscriptionTransferModal
      open
      onClose={onClose}
      channels={[{ id: C, title: 'Current', url: `https://www.youtube.com/channel/${C}` }]}
      existingChannelIds={options.existingChannelIds ?? new Set([B])}
      remainingChannelSlots={options.remainingChannelSlots}
      onImport={onImport}
    />,
  )
  return { onClose, onImport }
}

describe('YouTubeSubscriptionTransferModal', () => {
  it('uses an accessible hidden file input and previews deduplicated CSV rows', async () => {
    const onImport = vi.fn(async () => [{ id: A, status: 'imported' as const }])
    renderModal(onImport)
    const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!
    expect(input.hidden).toBe(true)
    expect(input.accept).toBe('.opml,.xml,.csv')
    expect(dialog().querySelector('[role="group"][aria-labelledby]')?.textContent).toContain(t('youtube.transfer.choose'))

    await chooseFile(new File([
      `Channel Id,Channel Title,Channel Url\n${A},Alpha,https://www.youtube.com/channel/${A}\n${A},Duplicate,https://www.youtube.com/channel/${A}\n${B},Existing,https://www.youtube.com/channel/${B}\nnope,Bad,https://www.youtube.com/channel/nope`,
    ], 'takeout.csv', { type: 'text/csv' }))

    expect(dialog().textContent).toContain(t('youtube.transfer.summary', { file: 'takeout.csv', total: 4, imported: 1, ignored: 2, errors: 1, warnings: 0 }))
    expect(dialog().textContent).toContain(t('youtube.transfer.issue_duplicate'))
    expect(dialog().textContent).toContain(t('youtube.transfer.issue_already_subscribed'))
    expect(dialog().textContent).toContain(t('youtube.transfer.issue_invalid_channel_id'))
    expect(button(t('youtube.transfer.confirm')).disabled).toBe(false)

    await click(t('youtube.transfer.confirm'))
    expect(onImport).toHaveBeenCalledWith([{
      id: A,
      title: 'Alpha',
      url: `https://www.youtube.com/channel/${A}`,
    }], expect.any(Function))
    expect(dialog().textContent).toContain(t('youtube.transfer.result_summary', { imported: 1, failed: 0 }))
    expect(button(t('youtube.transfer.confirm')).disabled).toBe(true)
  })

  it('previews OPML, keeps the result open and reports a partial import', async () => {
    const toast = vi.spyOn(useUi.getState(), 'toast').mockImplementation(() => '')
    renderModal(async () => [
      { id: A, status: 'imported' },
      { id: C, status: 'failed', error: 'quota exceeded' },
    ])
    await chooseFile(new File([
      `<opml version="2.0"><body><outline text="Alpha" xmlUrl="${youtubeChannelFeedUrl(A)}" /><outline text="Gamma" xmlUrl="${youtubeChannelFeedUrl(C)}" /></body></opml>`,
    ], 'subscriptions.xml', { type: 'application/xml' }))
    await click(t('youtube.transfer.confirm'))

    expect(dialog().textContent).toContain(t('youtube.transfer.result_summary', { imported: 1, failed: 1 }))
    expect(dialog().textContent).toContain('quota exceeded')
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: 'warning' }))
  })

  it('rejects unsupported and oversized files without reading them', async () => {
    renderModal()
    const text = vi.fn(async () => '')
    const unsupported = new File(['{}'], 'subscriptions.json')
    const oversized = new File(['x'], 'subscriptions.csv')
    Object.defineProperty(oversized, 'size', { value: 5 * 1024 * 1024 + 1 })
    const read = vi.spyOn(unsupported, 'text').mockImplementation(text)
    vi.spyOn(oversized, 'text').mockImplementation(text)

    await chooseFile(unsupported)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(t('youtube.transfer.file_unsupported_type'))
    expect(button(t('youtube.transfer.confirm')).disabled).toBe(true)
    await chooseFile(oversized)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(t('youtube.transfer.file_too_large'))
    expect(read).not.toHaveBeenCalled()
  })

  it('exports the supplied current channels through the shared download helper', async () => {
    renderModal()
    await click(t('youtube.transfer.export'))
    expect(downloadTextFile).toHaveBeenCalledWith(
      expect.stringMatching(/^youtube-subscriptions-\d{4}-\d{2}-\d{2}\.opml$/),
      expect.stringContaining(youtubeChannelFeedUrl(C)),
      'text/x-opml',
    )
  })

  it('renders only the first 50 preview channels and shows the estimated cost', async () => {
    const onImport = vi.fn<
      (channels: readonly { id: string, title: string, url: string }[], onProgress?: (completed: number, total: number) => void) => Promise<readonly YouTubeSubscriptionTransferImportOutcome[]>
    >(async () => [])
    renderModal(onImport)
    const rows = Array.from({ length: 60 }, (_, index) => {
      const id = `UC${String(index).padStart(22, '0')}`
      return `${id},Channel ${index}`
    })
    await chooseFile(new File([`Channel Id,Channel Title\n${rows.join('\n')}`], 'many.csv'))

    expect(dialog().querySelectorAll('li')).toHaveLength(50)
    expect(dialog().textContent).toContain(t('youtube.transfer.more_channels', { count: 10, limit: 50, max: 500 }))
    expect(dialog().textContent).toContain(t('youtube.transfer.cost_estimate', { units: 60, count: 60 }))

    await click(t('youtube.transfer.confirm'))
    expect(vi.mocked(onImport).mock.calls[0]?.[0]).toHaveLength(60)
  })

  it('blocks an import that exceeds the remaining channel slots', async () => {
    const onImport = vi.fn(async () => [])
    renderModal(onImport, { existingChannelIds: new Set(), remainingChannelSlots: 1 })
    await chooseFile(new File([
      `Channel Id,Channel Title\n${A},Alpha\n${C},Gamma`,
    ], 'two.csv'))

    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
      t('youtube.transfer.capacity_exceeded', { imported: 2, remaining: 1, over: 1 }),
    )
    expect(button(t('youtube.transfer.confirm')).disabled).toBe(true)
    expect(onImport).not.toHaveBeenCalled()
  })

  it('reports import progress from the caller', async () => {
    let finish!: (outcomes: readonly YouTubeSubscriptionTransferImportOutcome[]) => void
    let report!: (completed: number, total: number) => void
    const onImport = vi.fn((_channels: readonly { id: string, title: string, url: string }[], onProgress?: (completed: number, total: number) => void) => {
      report = onProgress!
      return new Promise<readonly YouTubeSubscriptionTransferImportOutcome[]>((resolve) => { finish = resolve })
    })
    renderModal(onImport, { existingChannelIds: new Set() })
    await chooseFile(new File([
      `Channel Id,Channel Title\n${A},Alpha\n${C},Gamma`,
    ], 'two.csv'))
    await click(t('youtube.transfer.confirm'))
    expect(dialog().textContent).toContain(t('youtube.transfer.import_progress', { completed: 0, total: 2 }))

    act(() => { report(1, 2) })
    expect(dialog().textContent).toContain(t('youtube.transfer.import_progress', { completed: 1, total: 2 }))
    await act(async () => {
      finish([{ id: A, status: 'imported' }, { id: C, status: 'imported' }])
    })
    expect(dialog().textContent).toContain(t('youtube.transfer.result_summary', { imported: 2, failed: 0 }))
  })

  it('reports rejected imports and allows a retry', async () => {
    const toast = vi.spyOn(useUi.getState(), 'toast').mockImplementation(() => '')
    const onImport = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([{ id: A, status: 'imported' }])
    renderModal(onImport)
    await chooseFile(new File([
      `Channel Id,Channel Title\n${A},Alpha`,
    ], 'takeout.csv'))
    await click(t('youtube.transfer.confirm'))
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'network down', tone: 'danger' }))
    expect(button(t('youtube.transfer.confirm')).disabled).toBe(false)
    await click(t('youtube.transfer.confirm'))
    expect(onImport).toHaveBeenCalledTimes(2)
    expect(dialog().textContent).toContain(t('youtube.transfer.result_summary', { imported: 1, failed: 0 }))
  })
})
