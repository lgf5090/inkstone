import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

const args = process.argv.slice(2)
const valueOf = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const url = valueOf('url', 'http://127.0.0.1:5173/development/database')
const chrome = valueOf('chrome', process.env.CHROME_PATH ?? 'chrome')
const port = Number(valueOf('port', '9222'))
const width = Number(valueOf('width', '1440'))
const height = Number(valueOf('height', '900'))
const setupOwner = args.includes('--setup-owner')
const smoke = args.includes('--smoke')
const auditOnly = args.includes('--audit-only')
const providedProfile = valueOf('profile')
const profile = providedProfile ?? await mkdtemp(join(tmpdir(), 'inkstone-db-profile-'))
const child = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
], { stdio: 'ignore', windowsHide: true })

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForDebugger() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return await response.json()
    } catch {
      // Retry while Chrome starts.
    }
    await wait(250)
  }
  throw new Error('Chrome remote debugging did not become ready')
}

async function main() {
  const version = await waitForDebugger()
  const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then((response) => response.json())
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let sequence = 0
  const pending = new Map()
  const consoleErrors = []
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text)
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
      consoleErrors.push(message.params.args.map((entry) => entry.value ?? entry.description ?? '').join(' '))
    }
    if (!message.id) return
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  const waitFor = async (expression, timeoutMs = 15_000) => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (await evaluate(expression)) return
      await wait(100)
    }
    const state = await evaluate(`({ readyState: document.readyState, path: location.pathname, text: document.body?.innerText?.slice(0, 500) })`)
    throw new Error(`Timed out waiting for ${expression}; page=${JSON.stringify(state)}; console=${JSON.stringify(consoleErrors.slice(-10))}`)
  }
  const sample = async (name, action) => {
    const samples = []
    for (let index = 0; index < 30; index += 1) {
      const started = await evaluate('performance.now()')
      await action()
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      samples.push(await evaluate('performance.now()') - started)
    }
    samples.sort((left, right) => left - right)
    return {
      name,
      p50: Number(samples[Math.floor(samples.length * 0.5)].toFixed(2)),
      p95: Number(samples[Math.floor(samples.length * 0.95)].toFixed(2)),
      max: Number(samples.at(-1).toFixed(2)),
    }
  }
  const auditAccessibility = () => evaluate(`(() => {
    const parse = (value) => {
      const match = value.match(/rgba?\\(([^)]+)\\)/)
      if (!match) return null
      const parts = match[1].split(',').map((part) => Number.parseFloat(part))
      return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 }
    }
    const luminance = (color) => {
      const values = [color.r, color.g, color.b].map((value) => {
        const channel = value / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      })
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722
    }
    const background = (element) => {
      let current = element
      while (current) {
        const color = parse(getComputedStyle(current).backgroundColor)
        if (color && color.a > 0.95) return color
        current = current.parentElement
      }
      return { r: 255, g: 255, b: 255, a: 1 }
    }
    const visible = (element) => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    }
    const contrastFailures = []
    const smallTargets = []
    const unnamedControls = []
    const root = document.querySelector('[data-testid="studio-app-root"]') ?? document.body
    for (const element of root.querySelectorAll('button, a, input, textarea, [role="button"], [role="tab"], p, span, li, th, td')) {
      if (!visible(element)) continue
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      const text = (element.innerText || element.getAttribute('aria-label') || element.getAttribute('placeholder') || '').trim()
      if (element.matches('button, a, input, textarea, [role="button"], [role="tab"]')) {
        if (!text) unnamedControls.push(element.outerHTML.slice(0, 180))
        if (rect.width < 44 || rect.height < 44) smallTargets.push({ tag: element.tagName, text, width: Math.round(rect.width), height: Math.round(rect.height) })
      }
      if (!text || element.children.length > 0) continue
      const foreground = parse(style.color)
      if (!foreground) continue
      const bg = background(element)
      const light = Math.max(luminance(foreground), luminance(bg))
      const dark = Math.min(luminance(foreground), luminance(bg))
      const ratio = (light + 0.05) / (dark + 0.05)
      const size = Number.parseFloat(style.fontSize)
      const large = size >= 24 || (size >= 18.66 && Number.parseInt(style.fontWeight, 10) >= 700)
      if (ratio < (large ? 3 : 4.5)) contrastFailures.push({ text: text.slice(0, 80), ratio: Number(ratio.toFixed(2)), size })
    }
    return {
      contrastFailures: contrastFailures.slice(0, 20),
      contrastFailureCount: contrastFailures.length,
      smallTargetCount: smallTargets.length,
      smallTargets: smallTargets.slice(0, 20),
      unnamedControlCount: unnamedControls.length,
      unnamedControls: unnamedControls.slice(0, 20),
    }
  })()`)

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Performance.enable')
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 })
  const navigation = send('Page.navigate', { url })
  try {
    await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[role="tablist"], [role="dialog"], input'))`)
  } catch {
    await send('Page.navigate', { url: new URL('/', url).href })
    await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[role="dialog"], input'))`, 30_000)
    await send('Page.navigate', { url })
    await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[role="tablist"], [role="dialog"], input'))`, 30_000)
  }
  await navigation

  let initial = await evaluate(`(() => ({
    title: document.title,
    path: location.pathname,
    text: document.body.innerText.slice(0, 500),
    domNodes: document.getElementsByTagName('*').length,
    gridCells: document.querySelectorAll('[data-cell]').length,
    tabs: document.querySelectorAll('[role="tab"]').length,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }))()`)
  if (setupOwner && await evaluate(`Boolean(document.querySelector('input[autocomplete="username"]') && document.querySelector('input[autocomplete="new-password"]'))`)) {
    const credentials = JSON.stringify({
      username: 'studio-smoke',
      password: `${randomBytes(18).toString('base64url')}Aa1!`,
    })
    await evaluate(`(() => {
      const credentials = ${credentials}
      const setValue = (input, value) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const username = document.querySelector('input[autocomplete="username"]')
      const passwords = [...document.querySelectorAll('input[type="password"][autocomplete="new-password"]')]
      if (!username || passwords.length < 2) return false
      setValue(username, credentials.username)
      passwords.forEach((input) => setValue(input, credentials.password))
      document.querySelector('form')?.requestSubmit()
      return true
    })()`)
    await waitFor(`document.readyState === 'complete' && !document.querySelector('input[autocomplete="username"]')`, 30_000)
    await send('Page.navigate', { url })
    await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[role="tablist"], [data-result-column-count], input'))`, 30_000)
    initial = await evaluate(`(() => ({
      title: document.title,
      path: location.pathname,
      text: document.body.innerText.slice(0, 500),
      domNodes: document.getElementsByTagName('*').length,
      gridCells: document.querySelectorAll('[data-cell]').length,
      tabs: document.querySelectorAll('[role="tab"]').length,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`)
  }
  const budgets = [await sample('primary-action-feedback', async () => {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((entry) => /run|execute|save|apply/i.test(entry.textContent || ''))
      button?.click()
      return Boolean(button)
    })()`)
  })]
  if (initial.tabs > 1) {
    budgets.push(await sample('tab-switch', async () => {
      await evaluate(`(() => {
        const tabs = [...document.querySelectorAll('[role="tab"]')]
        const current = tabs.findIndex((entry) => entry.getAttribute('aria-selected') === 'true')
        tabs[(current + 1) % tabs.length]?.click()
      })()`)
    }))
  }
  const desktopAccessibility = await auditAccessibility()
  const originalTheme = await evaluate(`document.documentElement.dataset.theme ?? 'dark'`)
  const themeAccessibility = {}
  for (const theme of ['light', 'dark']) {
    await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    themeAccessibility[theme] = await auditAccessibility()
  }
  await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(originalTheme)}`)
  let smokeResult = null
  if (smoke && !auditOnly) {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((entry) => /New blank local|\u65b0\u5efa\u7a7a\u767d\u672c\u5730\u5e93/i.test(entry.textContent || ''))
      button?.click()
      return Boolean(button)
    })()`)
    await waitFor(`Boolean(document.querySelector('.cm-content, textarea'))`, 30_000)
    await evaluate(`(() => {
      const editor = document.querySelector('.cm-content, textarea')
      editor?.focus()
      return Boolean(editor)
    })()`)
    await send('Input.insertText', { text: 'SELECT 1;' })
    await waitFor(`[...document.querySelectorAll('button')].some((entry) => /^(\u8fd0\u884c|\u6267\u884c|Run|Execute)/.test((entry.textContent || '').trim()) && !entry.disabled)`, 30_000)
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((entry) => /^(\u8fd0\u884c|\u6267\u884c|Run|Execute)/.test((entry.textContent || '').trim()))
      button?.click()
      return Boolean(button)
    })()`)
    await waitFor(`Boolean(document.querySelector('[data-result-column-count]'))`, 30_000)
    smokeResult = await evaluate(`(() => ({
      path: location.pathname,
      text: document.body.innerText.slice(0, 800),
      gridCells: document.querySelectorAll('[data-cell]').length,
      columnCount: document.querySelector('[data-result-column-count]')?.getAttribute('data-result-column-count'),
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`)
  }

  let narrow = null
  if (setupOwner || providedProfile) {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await send('Page.navigate', { url })
    await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[role="tablist"], input'))`, 30_000)
    narrow = await evaluate(`(() => ({
      path: location.pathname,
      text: document.body.innerText.slice(0, 500),
      domNodes: document.getElementsByTagName('*').length,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      viewportWidth: document.documentElement.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
    }))()`)
  }
  const narrowAccessibility = narrow ? await auditAccessibility() : null

  const metrics = await send('Performance.getMetrics')
  const output = {
    browser: version.Browser,
    url,
    viewport: { width, height },
    initial,
    budgets,
    smoke: smokeResult,
    narrow,
    accessibility: { desktop: desktopAccessibility, narrow: narrowAccessibility, themes: themeAccessibility },
    metrics: Object.fromEntries(metrics.metrics.map((entry) => [entry.name, entry.value])),
  }
  console.log(JSON.stringify(output, null, 2))
  socket.close()
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  if (child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  if (!providedProfile) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await wait(500)
      try {
        await rm(profile, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 5) console.warn('Chrome profile cleanup failed:', error instanceof Error ? error.message : String(error))
      }
    }
  }
}
