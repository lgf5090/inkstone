// @vitest-environment jsdom
/**
 * A download link has to outlive the click that starts it: revoking the object URL in the same tick can
 * cancel the download before the browser has read the blob.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { triggerDownload } from './lib/export-engine'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('triggerDownload', () => {
  it('revokes the object URL after the click has had a moment to start the download', () => {
    vi.useFakeTimers()
    const revoke = vi.fn()
    const create = vi.fn(() => 'blob:color-download')
    vi.stubGlobal('URL', { ...URL, createObjectURL: create, revokeObjectURL: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    triggerDownload('hello', 'palette.gpl')

    expect(click).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(revoke).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1000)
    expect(revoke).toHaveBeenCalledWith('blob:color-download')
  })
})