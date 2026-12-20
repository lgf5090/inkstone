// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useMusicQuery, type MusicQueryOptions } from '../src/client/features/music/query'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface ProbeProps {
  loader: (signal: AbortSignal) => Promise<string>
  deps: readonly unknown[]
  options?: MusicQueryOptions
}

function Probe({ loader, deps, options }: ProbeProps) {
  const query = useMusicQuery(loader, deps, options)
  return createElement('output', null, JSON.stringify({
    data: query.data,
    status: query.status,
    error: query.error,
  }))
}

interface Snapshot {
  data: string | null
  status: string
  error: string | null
}

let rendered: RenderedElement | null = null

function read(): Snapshot {
  return JSON.parse(rendered!.container.querySelector('output')!.textContent ?? '{}') as Snapshot
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => window.setTimeout(resolve, 0))
  })
}

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
})

describe('useMusicQuery', () => {
  it('keeps the previous answer visible while the next load is in flight', async () => {
    installTestGlobals()
    const first = deferred<string>()
    const second = deferred<string>()
    const pending = [first, second]
    const loader = () => pending.shift()!.promise
    rendered = renderElement(createElement(Probe, { loader, deps: ['a'] }))
    expect(read().status).toBe('loading')
    first.resolve('A')
    await flush()
    expect(read()).toEqual({ data: 'A', status: 'ready', error: null })

    rendered.rerender(createElement(Probe, { loader, deps: ['b'] }))
    expect(read()).toMatchObject({ data: 'A', status: 'loading' })
    second.resolve('B')
    await flush()
    expect(read()).toEqual({ data: 'B', status: 'ready', error: null })
  })

  it('clears the previous answer on reload and on disable when keepPreviousData is false', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    const pending = [first, second]
    const loader = () => pending.shift()!.promise
    rendered = renderElement(createElement(Probe, { loader, deps: ['a'], options: { keepPreviousData: false } }))
    first.resolve('A')
    await flush()
    expect(read()).toMatchObject({ data: 'A', status: 'ready' })

    rendered.rerender(createElement(Probe, { loader, deps: ['b'], options: { keepPreviousData: false } }))
    expect(read()).toMatchObject({ data: null, status: 'loading' })
    second.resolve('B')
    await flush()
    expect(read()).toMatchObject({ data: 'B', status: 'ready' })

    rendered.rerender(createElement(Probe, {
      loader, deps: ['b'], options: { keepPreviousData: false, enabled: false },
    }))
    expect(read()).toEqual({ data: null, status: 'idle', error: null })
  })

  it('clears data and error when disabled with clearOnDisabled', async () => {
    const failing = deferred<string>()
    const loader = () => failing.promise
    rendered = renderElement(createElement(Probe, { loader, deps: [], options: { clearOnDisabled: true } }))
    await act(async () => {
      failing.reject(new Error('boom'))
      await Promise.resolve()
    })
    expect(read()).toMatchObject({ status: 'error', error: 'boom' })

    rendered.rerender(createElement(Probe, { loader, deps: [], options: { clearOnDisabled: true, enabled: false } }))
    expect(read()).toEqual({ data: null, status: 'idle', error: null })
  })

  it('aborts an in-flight load on dep change and ignores its late answer', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    const pending = [first, second]
    const signals: AbortSignal[] = []
    const loader = (signal: AbortSignal) => {
      signals.push(signal)
      return pending.shift()!.promise
    }
    rendered = renderElement(createElement(Probe, { loader, deps: ['a'] }))
    expect(signals).toHaveLength(1)

    rendered.rerender(createElement(Probe, { loader, deps: ['b'] }))
    expect(signals[0]!.aborted).toBe(true)
    expect(signals).toHaveLength(2)

    await act(async () => {
      first.resolve('stale')
      await Promise.resolve()
    })
    await flush()
    expect(read()).toMatchObject({ status: 'loading', data: null })

    await act(async () => {
      second.resolve('fresh')
      await Promise.resolve()
    })
    await flush()
    expect(read()).toEqual({ data: 'fresh', status: 'ready', error: null })
  })
})