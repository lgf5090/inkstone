// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useStudioRequest, type StudioRequest, type StudioRequestController } from './use-studio-request'

let current: StudioRequestController | null = null
let rendered: RenderedElement | null = null

function Probe() {
  current = useStudioRequest()
  return null
}

function requests(): StudioRequestController {
  if (!current) throw new Error('request hook is not mounted')
  return current
}

beforeEach(() => {
  rendered = renderElement(createElement(Probe))
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  current = null
})

describe('useStudioRequest', () => {
  it('aborts and invalidates the previous request when a newer one starts', () => {
    let first!: StudioRequest
    let second!: StudioRequest
    act(() => {
      first = requests().start()
      second = requests().start()
    })

    expect(first.sequence).toBe(1)
    expect(second.sequence).toBe(2)
    expect(first.signal.aborted).toBe(true)
    expect(second.signal.aborted).toBe(false)
    expect(first.isCurrent()).toBe(false)
    expect(second.isCurrent()).toBe(true)
  })

  it('invalidates before abort listeners run when cancelled', () => {
    let request!: StudioRequest
    let currentDuringAbort = true
    act(() => {
      request = requests().start()
      request.signal.addEventListener('abort', () => {
        currentDuringAbort = request.isCurrent()
      }, { once: true })
      requests().cancel()
    })

    expect(currentDuringAbort).toBe(false)
    expect(request.signal.aborted).toBe(true)
    expect(request.isCurrent()).toBe(false)
  })

  it('keeps the latest request current until another start or cancellation', () => {
    let request!: StudioRequest
    act(() => {
      request = requests().start()
    })
    expect(request.isCurrent()).toBe(true)

    rendered!.rerender(createElement(Probe))
    expect(request.isCurrent()).toBe(true)
  })

  it('keeps controller callbacks stable across renders', () => {
    const start = requests().start
    const cancel = requests().cancel
    rendered!.rerender(createElement(Probe))
    expect(requests().start).toBe(start)
    expect(requests().cancel).toBe(cancel)
  })

  it('aborts and invalidates an in-flight request on unmount', () => {
    let request!: StudioRequest
    act(() => {
      request = requests().start()
    })
    rendered!.unmount()
    rendered = null

    expect(request.signal.aborted).toBe(true)
    expect(request.isCurrent()).toBe(false)
  })
})
