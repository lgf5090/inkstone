import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  datedJsonName,
  downloadBlob,
  downloadJson,
} from '../src/client/features/development/api-tester/lib/download'

const createObjectURL = vi.fn((_blob: Blob) => 'blob:inkstone-download')
const revokeObjectURL = vi.fn()
let clicked: HTMLAnchorElement | null = null

beforeEach(() => {
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  clicked = null
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked = this
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('API Tester downloads', () => {
  it('clicks a temporary anchor and revokes the object URL it created', () => {
    const blob = new Blob(['hello'], { type: 'text/plain' })
    downloadBlob('notes.txt', blob)
    expect(createObjectURL).toHaveBeenCalledWith(blob)
    expect(clicked).not.toBeNull()
    expect(clicked!.getAttribute('download')).toBe('notes.txt')
    expect(clicked!.getAttribute('href')).toBe('blob:inkstone-download')
    // The anchor is taken out of the document even though nothing ever navigated to it.
    expect(document.body.contains(clicked!)).toBe(false)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:inkstone-download')
  })

  it('writes JSON as an indented, typed blob', async () => {
    downloadJson('export.json', { a: 1 })
    const blob = createObjectURL.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    expect(blob!.type).toBe('application/json')
    expect(await blob!.text()).toBe(JSON.stringify({ a: 1 }, null, 2))
  })

  it('dates export names', () => {
    expect(datedJsonName('workspace')).toBe(`workspace-${new Date().toISOString().slice(0, 10)}.json`)
  })
})
