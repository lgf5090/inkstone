import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const args = process.argv.slice(2)
const valueOf = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const url = valueOf('url', 'http://127.0.0.1:5173/development/database')
const chrome = valueOf('chrome', process.env.CHROME_PATH ?? 'chrome')
const port = Number(valueOf('port', '9222'))
const profile = await mkdtemp(join(tmpdir(), 'inkstone-db-profile-'))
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
      // Chrome may still be starting.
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
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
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
    throw new Error(`Timed out waiting for ${expression}`)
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

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Performance.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  const navigation = send('Page.navigate', { url })
  await waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('[data-studio-app], [role="dialog"], input'))`)
  await navigation

  const initial = await evaluate(`(() => ({
    title: document.title,
    path: location.pathname,
    text: document.body.innerText.slice(0, 500),
    domNodes: document.getElementsByTagName('*').length,
    gridCells: document.querySelectorAll('[data-cell]').length,
    tabs: document.querySelectorAll('[role="tab"]').length,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }))()`)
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
  const metrics = await send('Performance.getMetrics')
  const output = {
    browser: version.Browser,
    url,
    initial,
    budgets,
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
  child.kill()
  await wait(250)
  await rm(profile, { recursive: true, force: true })
}
