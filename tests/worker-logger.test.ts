// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger, setLogLevel } from '../src/worker/lib/logger'

afterEach(() => {
  setLogLevel(undefined)
  vi.restoreAllMocks()
})

describe('worker logger', () => {
  it('keeps the prefix and scope while redacting URLs and credentials from details', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    logger.warn('music/stream', '[inkstone] relay failed', new Error('fetch https://cdn.example/a.mp3?x=1 failed'))
    expect(warn).toHaveBeenCalledTimes(1)
    const line = String(warn.mock.calls[0][0])
    expect(line.startsWith('[inkstone] [music/stream] relay failed ')).toBe(true)
    expect(line).not.toContain('https://')
    expect(line).toContain('[url]')

    logger.warn('music/providers', 'cookie rejected', 'cookie=abc123&x=1')
    const second = String(warn.mock.calls[1][0])
    expect(second).toContain('cookie=[redacted]')
    expect(second).not.toContain('abc123')
  })

  it('filters by LOG_LEVEL and restores the default for unknown values', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    logger.debug('scope', 'hidden')
    logger.info('scope', 'hidden')
    logger.warn('scope', 'shown')
    expect(debug).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)

    setLogLevel('DEBUG')
    logger.debug('scope', 'shown')
    logger.info('scope', 'shown')
    expect(debug).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledTimes(1)

    setLogLevel('silent')
    logger.warn('scope', 'hidden')
    logger.error('scope', 'hidden')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()

    setLogLevel('verbose')
    logger.warn('scope', 'shown again')
    expect(warn).toHaveBeenCalledTimes(2)
  })
})