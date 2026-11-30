import { mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises'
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
const deepLocal = args.includes('--deep-local')
const focusOnly = args.includes('--focus-only')
const responsive = args.includes('--responsive')
const verbose = args.includes('--verbose')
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
  let downloadFilename = null
  let downloadState = null
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Browser.downloadWillBegin') downloadFilename = message.params?.suggestedFilename ?? null
    if (message.method === 'Browser.downloadProgress') downloadState = message.params ?? null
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
  const stage = (name) => { if (verbose) console.error(`[verify] ${name}`) }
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
  const clickText = (source) => evaluate(`(() => {
    const pattern = new RegExp(${JSON.stringify(source)}, 'i')
    const button = [...document.querySelectorAll('button')].find((entry) => pattern.test((entry.textContent || '').trim()))
    button?.click()
    return Boolean(button)
  })()`)
  const clickControl = (source) => evaluate(`(() => {
    const pattern = new RegExp(${JSON.stringify(source)}, 'i')
    const button = [...document.querySelectorAll('button')].find((entry) => pattern.test(entry.getAttribute('aria-label') ?? '') || pattern.test((entry.textContent || '').trim()))
    button?.click()
    return Boolean(button)
  })()`)
  const clickPanelText = (source) => evaluate(`(() => {
    const activeTab = document.querySelector('[role="tab"][aria-selected="true"]')
    const panel = activeTab ? document.getElementById(activeTab.getAttribute('aria-controls')) : null
    const pattern = new RegExp(${JSON.stringify(source)}, 'i')
    const button = [...(panel?.querySelectorAll('button') ?? [])].find((entry) => pattern.test((entry.textContent || '').trim()))
    button?.click()
    return Boolean(button)
  })()`)
  const waitForText = (text, timeoutMs = 30_000) => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, timeoutMs)
  const waitForButton = (source, timeoutMs = 30_000) => waitFor(`[...document.querySelectorAll('button')].some((entry) => new RegExp(${JSON.stringify(source)}, 'i').test((entry.textContent || '').trim()))`, timeoutMs)
  const setDomInputValue = async (selector, value) => {
    await evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)})
      if (!input) return false
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
  }
  const uploadFile = async (selector, filePath) => {
    await send('DOM.enable')
    const document = await send('DOM.getDocument')
    const node = await send('DOM.querySelector', { nodeId: document.root.nodeId, selector })
    if (!node.nodeId) throw new Error(`Missing file input ${selector}`)
    await send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [filePath] })
  }
  const pressKey = async (key, modifiers = 0) => {
    const code = key === 'Enter' ? 13 : key === 'Escape' ? 27 : key === 'Tab' ? 9 : 0
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers })
  }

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
  await send('Page.bringToFront')
  let focusResult = null
  if (focusOnly) {
    await clickControl('^New connection$|^\u65b0\u5efa\u8fde\u63a5$')
    await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
    await wait(200)
    const before = await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]')
      return {
        hasFocus: document.hasFocus(),
        autoFocus: dialog?.contains(document.activeElement) ?? false,
        active: document.activeElement?.outerHTML?.slice(0, 240) ?? '',
        text: dialog?.innerText ?? '',
      }
    })()`)
    for (let index = 0; index < 6; index += 1) await pressKey('Tab')
    const contained = await evaluate(`document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false`)
    await pressKey('Escape')
    await wait(500)
    const closed = await evaluate(`!document.querySelector('[role="dialog"]')`)
    focusResult = { before, contained, closed }
    if (!closed) {
      await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((entry) => /close|\u5173\u95ed/i.test(entry.getAttribute('aria-label') ?? ''))?.click()`)
    }
  }
  let deepResult = null
  if (deepLocal) {
    const deepDir = await mkdtemp(join(tmpdir(), 'inkstone-db-deep-'))
    try {
      stage('deep-local:start')
      await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: deepDir, eventsEnabled: true })
      await clickControl('^New blank local database$|^\u65b0\u5efa\u7a7a\u767d\u672c\u5730\u5e93$')
      await waitFor(`Boolean(document.querySelector('.cm-content, textarea'))`)
      await evaluate(`document.querySelector('.cm-content, textarea')?.focus()`)
      const sql = [
        'CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL);',
        'CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), note TEXT);',
        "INSERT INTO parent VALUES (1, 'one'), (2, 'two');",
        "INSERT INTO child VALUES (10, 1, NULL), (11, 2, '');",
      ].join('\n')
      await send('Input.insertText', { text: sql })
      await clickText('^Run all$|^\u6267\u884c\u5168\u90e8$')
      await waitFor(`Boolean(document.querySelector('[data-studio-table="child"]'))`)
      stage('deep-local:schema')
      const schemaReady = await evaluate(`({
        parent: Boolean(document.querySelector('[data-studio-table="parent"]')),
        child: Boolean(document.querySelector('[data-studio-table="child"]')),
      })`)

      await evaluate(`document.querySelector('[data-studio-table="parent"] button[title="parent"]')?.click()`)
      await waitFor(`Boolean(document.querySelector('[role="grid"] [data-cell="0-1"]'))`)
      const initialGrid = await evaluate(`({
        rows: document.querySelectorAll('[role="row"]').length,
        first: document.querySelector('[data-cell="0-1"]')?.textContent,
        second: document.querySelector('[data-cell="1-1"]')?.textContent,
      })`)

      await evaluate(`document.querySelector('[data-cell="0-1"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
      await waitFor(`Boolean(document.querySelector('[data-cell="0-1"] input'))`)
      await setDomInputValue('[data-cell="0-1"] input', 'ONE')
      await pressKey('Enter')
      await waitForButton('^Commit 1|^\u63d0\u4ea4 1')
      await clickText('^Commit 1|^\u63d0\u4ea4 1')
      await waitFor(`document.querySelector('[data-cell="0-1"]')?.textContent === 'ONE'`)
      stage('deep-local:row-edit')
      const rowEdit = await evaluate(`document.querySelector('[data-cell="0-1"]')?.textContent`)

      await evaluate(`document.querySelector('[data-cell="0-1"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
      await waitFor(`Boolean(document.querySelector('[data-cell="0-1"] input'))`)
      await setDomInputValue('[data-cell="0-1"] input', 'TWO')
      await pressKey('Enter')
      await waitForButton('^Commit 1|^\u63d0\u4ea4 1')
      await evaluate(`document.querySelector('[role="columnheader"] button[aria-label^="name:"]')?.click()`)
      await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
      const dirtyGuardText = await evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? ''`)
      await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]')
        const cancel = [...dialog.querySelectorAll('button')].find((entry) => /^(Cancel|\u53d6\u6d88)$/.test(entry.textContent?.trim() ?? ''))
        cancel?.click()
      })()`)
      await waitFor(`!document.querySelector('[role="dialog"]')`)
      const dirtyPreserved = await evaluate(`/Commit 1|\u63d0\u4ea4 1/.test(document.body.innerText)`)
      await clickText('^Discard$|^\u653e\u5f03$')

      await evaluate(`document.querySelector('[data-studio-table="parent"] button[aria-label="Edit schema"], [data-studio-table="parent"] button[aria-label="\u7f16\u8f91\u7ed3\u6784"]')?.click()`)
      await waitForButton('^SQL definition$|^SQL \u5b9a\u4e49$')
      await clickText('^SQL definition$|^SQL \u5b9a\u4e49$')
      await clickText('^CREATE VIEW$')
      await waitFor(`Boolean(document.querySelector('[role="dialog"] textarea'))`)
      await setDomInputValue('[role="dialog"] textarea', 'CREATE VIEW parent_view AS SELECT id, name FROM parent')
      await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]')
        const save = [...dialog.querySelectorAll('button')].find((entry) => /^(Save|\u4fdd\u5b58)$/.test(entry.textContent?.trim() ?? ''))
        save?.click()
      })()`)
      await waitForText('CREATE VIEW parent_view')
      await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]')
        const execute = [...dialog.querySelectorAll('button')].find((entry) => /^(Execute|\u6267\u884c)$/.test(entry.textContent?.trim() ?? ''))
        execute?.click()
      })()`)
      await waitFor(`Boolean(document.querySelector('[data-studio-object="view"][data-object-name="parent_view"]'))`)
      stage('deep-local:view')
      const viewCreated = await evaluate(`Boolean(document.querySelector('[data-studio-object="view"][data-object-name="parent_view"]'))`)

      const csvPath = join(deepDir, 'child.csv')
      await writeFile(csvPath, 'id,parent_id,note\n12,1,imported\n')
      await evaluate(`document.querySelector('[data-studio-table="child"] button[title="child"]')?.click()`)
      await waitFor(`Boolean(document.querySelector('[role="grid"]'))`)
      await clickPanelText('^Import$|^\u5bfc\u5165$')
      await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
      await uploadFile('[role="dialog"] input[type="file"]', csvPath)
      await waitFor(`[...document.querySelectorAll('[role="dialog"] button')].some((entry) => /^(Start import|\u5f00\u59cb\u5bfc\u5165)$/.test((entry.textContent || '').trim()) && !entry.disabled)`)
      await clickText('^Start import$|^\u5f00\u59cb\u5bfc\u5165$')
      await waitFor(`!document.querySelector('[role="dialog"]')`)
      await waitFor(`document.body.innerText.includes('imported')`)
      const csvImported = await evaluate(`document.body.innerText.includes('imported')`)

      const restorePath = join(deepDir, 'restore.sql')
      await writeFile(restorePath, "CREATE TABLE restored (id INTEGER PRIMARY KEY, value TEXT);\nINSERT INTO restored VALUES (1, 'ok');\n")
      await evaluate(`[...document.querySelectorAll('[role="tab"]')].find((entry) => /^(Query|\u67e5\u8be2)$/.test((entry.textContent || '').trim()))?.click()`)
      await clickPanelText('^Run file$|^\u6267\u884c\u6587\u4ef6$')
      await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
      await uploadFile('[role="dialog"] input[type="file"]', restorePath)
      await waitFor(`[...document.querySelectorAll('[role="dialog"] button')].some((entry) => /^(Start import|\u5f00\u59cb\u5bfc\u5165)$/.test((entry.textContent || '').trim()) && !entry.disabled)`)
      await clickText('^Start import$|^\u5f00\u59cb\u5bfc\u5165$')
      await waitFor(`Boolean(document.querySelector('[data-studio-table="restored"]'))`)
      const sqlRestored = await evaluate(`Boolean(document.querySelector('[data-studio-table="restored"]'))`)
      await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((entry) => /^(Cancel|\u53d6\u6d88)$/.test((entry.textContent || '').trim()))?.click()`)
      await waitFor(`!document.querySelector('[role="dialog"]')`)
      stage('deep-local:csv-restore')

      await evaluate(`document.querySelector('.cm-content, textarea')?.focus()`)
      await pressKey('a', 2)
      await send('Input.insertText', { text: 'WITH RECURSIVE cnt(x) AS (VALUES(1) UNION ALL SELECT x + 1 FROM cnt WHERE x < 100000000) SELECT sum(x) FROM cnt;' })
      await clickPanelText('^Run$|^\u6267\u884c$')
      await waitForButton('^Stop$|^\u505c\u6b62$')
      await clickPanelText('^Stop$|^\u505c\u6b62$')
      await waitFor(`!document.body.innerText.includes('Stop') && !document.body.innerText.includes('\u505c\u6b62') || Boolean(document.querySelector('[role="alert"]')?.innerText.includes('\u53d6\u6d88'))`)
      const queryCancelled = await evaluate(`Boolean(document.querySelector('[role="alert"]')?.innerText.includes('\u53d6\u6d88'))`)
      stage('deep-local:cancellation')

      await waitFor(`[...document.querySelectorAll('button')].some((entry) => /sqlite/i.test(entry.getAttribute('aria-label') ?? '') && !entry.disabled)`)
      const downloadLabels = await evaluate(`[...document.querySelectorAll('button')].map((entry) => ({ label: entry.getAttribute('aria-label'), disabled: entry.disabled })).filter((entry) => entry.label)`)
      const downloadClicked = await evaluate(`Boolean([...document.querySelectorAll('button')].find((entry) => /sqlite/i.test(entry.getAttribute('aria-label') ?? ''))?.click())`)
      let downloaded = null
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const files = await readdir(deepDir)
        const ready = files.find((file) => !file.endsWith('.crdownload'))
        if (ready) {
          downloaded = join(deepDir, ready)
          break
        }
        await wait(200)
      }
      stage('deep-local:download')
      const downloadCompleted = Boolean(downloaded)
      let oversizedRejected = null
      let reopened = null
      if (downloaded) {
        const oversized = join(deepDir, 'oversized.sqlite')
        await writeFile(oversized, '')
        await truncate(oversized, 100 * 1024 * 1024 + 1)
        await clickControl('^New connection$|^\u65b0\u5efa\u8fde\u63a5$')
        await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
        await evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]')
          if (!dialog || !/unsaved|unsubmitted|discard|\u672a\u63d0\u4ea4|\u653e\u5f03/i.test(dialog.innerText)) return
          const discard = [...dialog.querySelectorAll('button')].find((entry) => /discard|\u653e\u5f03/i.test(entry.textContent ?? ''))
          discard?.click()
        })()`)
        await waitForButton('^Local file$|^\u672c\u5730\u6587\u4ef6$')
        await clickText('^Local file$|^\u672c\u5730\u6587\u4ef6$')
        await uploadFile('[role="dialog"] input[type="file"]', oversized)
        await waitForText('100 MB')
        oversizedRejected = await evaluate(`document.body.innerText.includes('100 MB')`)
        await uploadFile('[role="dialog"] input[type="file"]', downloaded)
        await clickText('^Connect$|^\u8fde\u63a5$')
        await waitFor(`Boolean(document.querySelector('[data-studio-table="parent"]'))`)
        stage('deep-local:reopen')
        reopened = await evaluate(`({
          parent: Boolean(document.querySelector('[data-studio-table="parent"]')),
          view: Boolean(document.querySelector('[data-studio-object="view"][data-object-name="parent_view"]')),
        })`)
      }

      await evaluate(`[...document.querySelectorAll('[role="dialog"]')].reverse().forEach((dialog) => [...dialog.querySelectorAll('button')].find((entry) => /close|\u5173\u95ed/i.test(entry.getAttribute('aria-label') ?? ''))?.click())`)
      await waitFor(`!document.querySelector('[role="dialog"]')`)
      stage('deep-local:before-memory-fallback')
      await evaluate(`Object.defineProperty(navigator.storage, 'getDirectory', { configurable: true, value: () => Promise.reject(new Error('OPFS disabled for verification')) })`)
      await clickControl('^New blank local database$|^\u65b0\u5efa\u7a7a\u767d\u672c\u5730\u5e93$')
      await waitFor(`Boolean(document.querySelector('.cm-content, textarea, [role="dialog"]'))`)
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const clicked = await evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]')
          if (!dialog || !/unsaved|unsubmitted|discard|\u672a\u63d0\u4ea4|\u653e\u5f03/i.test(dialog.innerText)) return false
          const discard = [...dialog.querySelectorAll('button')].find((entry) => /discard|\u653e\u5f03/i.test(entry.textContent ?? ''))
          discard?.click()
          return Boolean(discard)
        })()`)
        if (!clicked) break
        await wait(250)
      }
      await waitFor(`!document.querySelector('[role="dialog"]')`)
      await waitFor(`Boolean(document.querySelector('.cm-content, textarea'))`)
      stage('deep-local:memory-fallback')
      const memoryFallback = await evaluate(`/in-memory|memory|\u5185\u5b58/.test(document.body.innerText)`)

      await waitFor(`!document.querySelector('[role="dialog"]')`)
      await clickControl('^New connection$|^\u65b0\u5efa\u8fde\u63a5$')
      await waitFor(`Boolean(document.querySelector('[role="dialog"]'))`)
      const focusState = await evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]')
        return {
          hasFocus: document.hasFocus(),
          autoFocus: dialog?.contains(document.activeElement) ?? false,
          active: document.activeElement?.outerHTML?.slice(0, 200) ?? '',
          focusable: dialog?.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])').length ?? 0,
        }
      })()`)
      if (!focusState.autoFocus) {
        await evaluate(`document.querySelector('[role="dialog"]')?.querySelector('button:not([disabled]), input:not([disabled])')?.focus()`)
      }
      const dialogBeforeEscape = await evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? ''`)
      for (let index = 0; index < 6; index += 1) await pressKey('Tab')
      const focusContained = await evaluate(`document.querySelector('[role="dialog"]')?.contains(document.activeElement) ?? false`)
      await pressKey('Escape')
      await wait(500)
      const dialogAfterEscape = await evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? ''`)
      const escapeClosed = dialogAfterEscape === ''
      if (!escapeClosed) {
        await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((entry) => /close|\u5173\u95ed/i.test(entry.getAttribute('aria-label') ?? ''))?.click()`)
      }

      await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: true })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await evaluate(`document.documentElement.dataset.accent = 'blue'`)
      const narrow320 = await evaluate(`({
        viewportWidth: document.documentElement.clientWidth,
        pageWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        accent: document.documentElement.dataset.accent,
      })`)
      stage('deep-local:narrow-320')
      const narrow320Accessibility = await auditAccessibility()
      const unnamedInteractive = narrow320Accessibility.unnamedControlCount

      deepResult = {
        schemaReady,
        initialGrid,
        rowEdit,
        dirtyGuardText: dirtyGuardText.slice(0, 300),
        dirtyPreserved,
        viewCreated,
        csvImported,
        sqlRestored,
        queryCancelled,
        download: { completed: downloadCompleted, filename: downloadFilename, bytes: (await readdir(deepDir)).length },
        oversizedRejected,
        reopened,
        memoryFallback,
        focusState,
        focusContained,
        escapeClosed,
        dialogBeforeEscape: dialogBeforeEscape.slice(0, 300),
        dialogAfterEscape: dialogAfterEscape.slice(0, 300),
        narrow320,
        narrow320Accessibility,
        unnamedInteractive,
      }
    } finally {
      await rm(deepDir, { recursive: true, force: true })
    }
  }

  stage('deep-local:complete')
  const desktopAccessibility = deepLocal ? null : await auditAccessibility()
  const originalTheme = await evaluate(`document.documentElement.dataset.theme ?? 'dark'`)
  const themeAccessibility = {}
  if (!deepLocal) {
    for (const theme of ['light', 'dark']) {
      await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      themeAccessibility[theme] = await auditAccessibility()
    }
  }
  await evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(originalTheme)}`)
  let responsiveAudits = []
  if (responsive && !deepLocal) {
    const originalAccent = await evaluate(`document.documentElement.dataset.accent ?? ''`)
    for (const auditWidth of [1280, 1180, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width: auditWidth, height: auditWidth < 768 ? 720 : 900, deviceScaleFactor: 1, mobile: auditWidth < 768 })
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      responsiveAudits.push({
        width: auditWidth,
        overflow: await evaluate(`document.documentElement.scrollWidth > document.documentElement.clientWidth`),
        accessibility: await auditAccessibility(),
      })
    }
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 })
    for (const accent of ['blue', 'violet', 'emerald', 'amber', 'rose']) {
      await evaluate(`document.documentElement.dataset.accent = ${JSON.stringify(accent)}`)
      await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      responsiveAudits.push({ accent, accessibility: await auditAccessibility() })
    }
    await evaluate(`document.documentElement.dataset.accent = ${JSON.stringify(originalAccent)}`)
  }
  let smokeResult = null
  if (smoke && !auditOnly && !deepLocal) {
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
  if ((setupOwner || providedProfile) && !deepLocal) {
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
    deepLocal: deepResult,
    focusOnly: focusResult,
    narrow,
    accessibility: { desktop: desktopAccessibility, narrow: narrowAccessibility, themes: themeAccessibility },
    responsive: responsiveAudits,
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
