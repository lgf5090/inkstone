import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const bootScript = readFileSync('public/boot.js', 'utf8')
const authorizeScript = readFileSync('public/authorize-login.js', 'utf8')
const viteConfig = readFileSync('vite.config.ts', 'utf8')

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-accent')
  document.documentElement.removeAttribute('data-background')
  document.documentElement.lang = 'en-US'
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type BootRecovery = { fail: () => void; ready: () => void; booted: () => boolean }

const startBootScript = (): BootRecovery => {
  new Function(bootScript)()
  return (window as unknown as { __inkstoneBoot: BootRecovery }).__inkstoneBoot
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const failScriptLoad = (src?: string, type = 'module'): void => {
  const script = document.createElement('script')
  script.type = type
  if (src) script.src = src
  document.head.appendChild(script)
  script.dispatchEvent(new Event('error'))
}

it('applies stored theme, accent, background, locale, and font scale', () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  localStorage.setItem('inkstone.ui', JSON.stringify({
    theme: 'dark',
    accent: 'indigo',
    background: 'white',
    fontScale: 19,
  }))
  localStorage.setItem('inkstone-locale', 'zh-CN')
  new Function(bootScript)()
  const root = document.documentElement
  expect(root.dataset.theme).toBe('dark')
  expect(root.dataset.accent).toBe('indigo')
  expect(root.dataset.background).toBe('white')
  expect(root.lang).toBe('zh-CN')
  expect(root.style.getPropertyValue('--prose-size')).toBe('19px')
})

it('falls back safely when storage holds invalid data', () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  localStorage.setItem('inkstone.ui', '{not json')
  expect(() => new Function(bootScript)()).not.toThrow()
})

it('posts credentials with the client header and reloads on success', async () => {
  document.body.innerHTML = [
    '<form id="login" class="login-form" data-sign-in-failed="sign-in failed fallback">',
    '<input name="username" value="owner"><input name="password" type="password" value="pw">',
    '<p id="error" class="error"></p><button class="primary" type="submit">go</button></form>',
  ].join('')
  const reload = vi.fn()
  // Declared with the two arguments `fetch` is called with, so reading the call's `init` is checked.
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('location', { reload })
  new Function(authorizeScript)()
  const form = document.getElementById('login') as HTMLFormElement
  form.dispatchEvent(new Event('submit', { cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({ method: 'POST' }))
  expect(fetchMock.mock.calls[0]![1]).toMatchObject({
    headers: { 'Content-Type': 'application/json', 'X-Inkstone-Client': '1' },
  })
  expect(reload).toHaveBeenCalled()
})

it('surfaces server message and local fallback on failure', async () => {
  document.body.innerHTML = [
    '<form id="login" data-sign-in-failed="sign-in failed fallback">',
    '<input name="username" value="owner"><input name="password" value="pw">',
    '<p id="error" class="error"></p><button type="submit">go</button></form>',
  ].join('')
  const fetchMock = vi.fn(async () => new Response(
    JSON.stringify({ error: { message: 'Incorrect username or password' } }),
    { status: 401 },
  ))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('location', { reload: vi.fn() })
  new Function(authorizeScript)()
  const form = document.getElementById('login') as HTMLFormElement
  const button = form.querySelector('button') as HTMLButtonElement
  form.dispatchEvent(new Event('submit', { cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(document.getElementById('error')!.textContent).toBe('Incorrect username or password')
  expect(button.disabled).toBe(false)
})

it('uses the localized fallback when the error body is unreadable', async () => {
  document.body.innerHTML = [
    '<form id="login" data-sign-in-failed="sign-in failed fallback">',
    '<input name="username" value="owner"><input name="password" value="pw">',
    '<p id="error" class="error"></p><button type="submit">go</button></form>',
  ].join('')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
  vi.stubGlobal('location', { reload: vi.fn() })
  new Function(authorizeScript)()
  const form = document.getElementById('login') as HTMLFormElement
  form.dispatchEvent(new Event('submit', { cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(document.getElementById('error')!.textContent).toBe('sign-in failed fallback')
})

it('reloads once for a failed start-up, then explains itself instead of looping', async () => {
  document.body.innerHTML = '<div id="boot" aria-hidden="true"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const recovery = startBootScript()

  recovery.fail()
  expect(reload).toHaveBeenCalledTimes(1)

  // The second failure cannot be answered by the same reload: a cached shell would come straight
  // back. It clears the client state that keeps the old document in place, then reloads once more.
  recovery.fail()
  expect(sessionStorage.getItem('inkstone.boot-recovery')).toBe('2')
  await flush()
  expect(reload).toHaveBeenCalledTimes(2)

  recovery.fail()
  expect(reload).toHaveBeenCalledTimes(2)
  const panel = document.querySelector('#boot .boot-failure')!
  expect(panel.getAttribute('role')).toBe('alert')
  expect(panel.querySelector('.boot-failure-title')!.textContent).toBe('Inkstone could not start')
  expect(panel.querySelector('.boot-failure-action')!.textContent).toBe('Reload')
  expect(document.getElementById('boot')!.hasAttribute('aria-hidden')).toBe(false)
})

it('unregisters the service worker and drops Inkstone caches before the second reload', async () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const unregister = vi.fn(async () => true)
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistrations: async () => [{ unregister }] },
  })
  const remove = vi.fn(async (key: string) => { void key; return true })
  vi.stubGlobal('caches', {
    keys: async () => ['inkstone-shell-old', 'inkstone-assets-old', 'different-origin-cache'],
    delete: remove,
  })
  try {
    const recovery = startBootScript()
    recovery.fail()
    recovery.fail()
    await flush()

    expect(unregister).toHaveBeenCalledTimes(1)
    expect(remove.mock.calls.map(([key]) => key)).toEqual(['inkstone-shell-old', 'inkstone-assets-old'])
    expect(reload).toHaveBeenCalledTimes(2)
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker')
  }
})

it('still reloads for the second attempt when clearing client state is unavailable', async () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('caches', { keys: async () => { throw new Error('cache storage unavailable') } })
  const recovery = startBootScript()

  recovery.fail()
  recovery.fail()
  await flush()
  expect(reload).toHaveBeenCalledTimes(2)
})

it('answers a module script that never loads before the app is up', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  startBootScript()

  failScriptLoad()
  expect(reload).toHaveBeenCalled()
})

it('answers a chunk of this deployment that is named but gone', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  startBootScript()

  failScriptLoad('/assets/index-DEADBEEF.js')
  expect(reload).toHaveBeenCalledTimes(1)
})

it('keeps a script the deployment did not emit out of the start-up decision', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  startBootScript()

  // The shape Cloudflare's analytics beacon takes: appended at the edge, then killed by CSP, by a
  // content blocker, or by the network — the reason it fails is none of the guard's business.
  failScriptLoad('https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e')
  expect(reload).not.toHaveBeenCalled()
  expect(document.querySelector('#boot .boot-failure')).toBeNull()
  expect(sessionStorage.getItem('inkstone.boot-recovery')).toBeNull()
})

it('keeps a same-origin file outside the build chunk list out of it too', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  startBootScript()

  // The drawing engine's own file tree is copied in beside the bundler's output, not emitted by it, and
  // a classic script is never this document's entry point.
  failScriptLoad('/vendor/excalidraw/excalidraw.production.min.js')
  failScriptLoad('/assets/index-DEADBEEF.js', 'text/javascript')
  expect(reload).not.toHaveBeenCalled()
})

it('spends a fresh guard on the reload the visitor asked for', async () => {
  document.body.innerHTML = '<div id="boot" aria-hidden="true"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const recovery = startBootScript()

  recovery.fail()
  recovery.fail()
  await flush()
  expect(reload).toHaveBeenCalledTimes(2)
  recovery.fail()
  const action = document.querySelector<HTMLButtonElement>('.boot-failure-action')!
  action.dispatchEvent(new Event('click'))

  expect(sessionStorage.getItem('inkstone.boot-recovery')).toBeNull()
  expect(reload).toHaveBeenCalledTimes(3)
  recovery.fail()
  expect(reload).toHaveBeenCalledTimes(4)
})

it('leaves a script that fails after the app booted to the feature that loaded it', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const recovery = startBootScript()

  recovery.ready()
  failScriptLoad()
  expect(reload).not.toHaveBeenCalled()
  expect(document.querySelector('#boot .boot-failure')).toBeNull()
})

it('lets the feature error boundary handle a lazy preload failure after boot', async () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const unregister = vi.fn(async () => true)
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistrations: async () => [{ unregister }] },
  })
  const deleteCache = vi.fn(async () => true)
  vi.stubGlobal('caches', { keys: async () => ['inkstone-shell-old'], delete: deleteCache })
  try {
    const recovery = startBootScript()
    recovery.ready()

    const event = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(unregister).not.toHaveBeenCalled()
    expect(deleteCache).not.toHaveBeenCalled()
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker')
  }
})

it('uses the boot recovery guard for a preload failure before the app renders', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  startBootScript()

  const event = new Event('vite:preloadError', { cancelable: true })
  window.dispatchEvent(event)

  expect(event.defaultPrevented).toBe(true)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('frees the reload guard for the next deploy once the app renders', () => {
  document.body.innerHTML = '<div id="boot"></div>'
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const recovery = startBootScript()

  recovery.ready()
  expect(sessionStorage.getItem('inkstone.boot-recovery')).toBeNull()

  recovery.fail()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('keeps a locked file from taking the dev server down instead of the page', () => {
  expect(viteConfig).toContain('watcherErrorsAreNotFatal()')
  expect(viteConfig).toMatch(/server\.watcher\.on\('error'/)
  expect(viteConfig).toMatch(/server:\s*\{[\s\S]*watch:\s*\{[\s\S]*ignored:\s*\[/)
  for (const pattern of ['**/.*.tmpdir/**', '**/*.tmp', '**/*.TMP', '**/*~RF*', '**/~$*', '**/tmp/**']) {
    expect(viteConfig, pattern).toContain("'" + pattern + "'")
  }
})
