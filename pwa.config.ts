import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const rootFile = (path: string) => fileURLToPath(new URL(path, import.meta.url))

const CORE_PUBLIC_ASSETS = [
  'apple-touch-icon.png',
  'boot.js',
  'inkstone-logo.svg',
  'manifest.webmanifest',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-maskable-512x512.png',
] as const

const OPTIONAL_PUBLIC_ASSETS = [
  'inkstone-markdown-demo.svg',
] as const

const PUBLIC_ASSETS = [...CORE_PUBLIC_ASSETS, ...OPTIONAL_PUBLIC_ASSETS] as const

const CORE_LAZY_MODULES = [
  '/src/client/App.tsx',
  // The tab host is what the authed page renders, so the chunk it lands in is part of the shell even
  // though the notebook itself hangs off it. Dropping it here leaves an offline boot with a rail and
  // no container: measured on this branch's build, AppShell's code moved into `AppTabHost-*.js` and
  // that chunk fell out of CORE_URLS until both names were listed.
  '/src/client/features/shell/AppTabHost.tsx',
  '/src/client/features/shell/AppShell.tsx',
  '/src/client/features/workspace/Workspace.tsx',
  // Public help must open on a cold offline navigation, not only after its chunk was visited.
  '/src/client/features/imgbed/help/HelpApp.tsx',
  '/src/client/features/music/MusicApp.tsx',
  '/src/client/features/music/pages/LocalMusicPage.tsx',
  '/src/client/features/music/pages/CloudDrivePage.tsx',
  '/src/client/features/music/components/OfflineLibraryPanel.tsx',
  '/src/client/features/music/offline/store.ts',
  '/src/shared/locales/en-US.ts',
  '/src/shared/locales/zh-CN.ts',
] as const

type BuildChunk = {
  type: 'chunk'
  fileName: string
  code: string
  isEntry: boolean
  imports: string[]
  facadeModuleId: string | null
  viteMetadata?: {
    importedCss?: Set<string>
  }
}

type BuildAsset = {
  type: 'asset'
  fileName: string
  source: string | Uint8Array
}

type BuildBundle = Record<string, BuildChunk | BuildAsset>

/** A chunk this large is a feature of its own, not a piece of the everyday shell. */
const HEAVY_CHUNK_BYTES = 300_000

/** What may be said about a push, when nothing about the note itself may be said. */
const PUSH_CHINESE_LOCALE = 'zh-CN'
const PUSH_ENGLISH_LOCALE = 'en-US'

/**
 * The one sentence a push notice is allowed to wear, in each of the two languages the app ships.
 *
 * It is fixed text chosen here rather than anything read off the payload: `sendPush`
 * (`src/worker/assistant/push.ts`) declares `aes128gcm` without the RFC 8291 encryption that name promises,
 * so a payload that carried note text would deliver it in plain text to a device through a push service the
 * deployment does not run. The shell is therefore empty on purpose, and the notice is a pointer to the app —
 * where the transport is the reader's own authenticated one — rather than a summary of what is waiting.
 *
 * The table is inlined into the worker by value and `pickPushNotificationCopy` is the same decision a test
 * can call directly, so `tests/service-worker-push.test.ts` can pin the shipped source to this file: a
 * worker that showed something else would be a drift no source read would catch.
 */
const PUSH_NOTIFICATION_COPY: Record<string, { title: string, body: string }> = {
  [PUSH_CHINESE_LOCALE]: { title: 'Inkstone 有待读的更新', body: '打开 Inkstone 看看有什么在等。' },
  [PUSH_ENGLISH_LOCALE]: { title: 'Inkstone has something to read', body: 'Open Inkstone to see what is waiting.' },
}

export type PushNotificationCopy = { title: string, body: string }

/**
 * Which sentence a device gets.
 *
 * A worker woken by a push has no page to ask what language the reader picked, so this follows the same
 * rule the app itself falls back to when nothing was saved: `detectInitialLocale`
 * (`src/client/lib/i18n.ts`) answers a `navigator.language` starting with `zh` with Chinese. A reader who
 * overrode the language inside the app is the case this cannot see, which is why the notice says nothing
 * that would be wrong to read in either language.
 */
export function pickPushNotificationCopy(language: string | null | undefined): PushNotificationCopy {
  return normalisePushLanguage(language) === PUSH_CHINESE_LOCALE
    ? PUSH_NOTIFICATION_COPY[PUSH_CHINESE_LOCALE]!
    : PUSH_NOTIFICATION_COPY[PUSH_ENGLISH_LOCALE]!
}

/** The same choice, spelled so the generated worker and this file cannot answer differently. */
function normalisePushLanguage(language: string | null | undefined): string {
  const tag = String(language ?? '').toLowerCase()
  return tag.startsWith('zh') ? PUSH_CHINESE_LOCALE : PUSH_ENGLISH_LOCALE
}

/** Where a press lands when the notice names nothing: the shelf the reader's notices live on. */
const NOTIFICATION_CENTER_URL = '/chat?notifications=1'

/** The screen one task lives at, and the prefix that says a pointer means a task. */
const TODO_TASK_PATH_PREFIX = '/todo/'
const TODO_TASK_LINK_PREFIX = 'todo:'

/** What a task id is allowed to be spelled of, and so what a pointer may name. */
const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Which screen a pressed notice opens, out of the pointer it carries.
 *
 * The pointer is `<app>:<id>` — `todo:<task id>` for a reminder — and it is the notice's own `data`, which
 * this worker wrote, and never the push payload: the payload reaches the push service in the clear because
 * `sendPush` declares a content coding it does not implement, so nothing here may be read off it, and a
 * notice that quoted it would be quoting whatever somebody posted. A notice that was never given a pointer
 * — every push this deployment sends today, and a hand-edited backup's digest — keeps its old answer, the
 * notification centre, because "somewhere the reader can read what arrived" is the honest fallback and an
 * empty tray is not.
 *
 * A pointer that is not a task, or names one in a shape that is not an id, is the same case: opening
 * whatever a stored string says would be following an address the deployment never chose, so it is treated
 * as having no destination at all.
 *
 * Inlined into the worker by value, and exported so `tests/service-worker-push.test.ts` can pin the shipped
 * source to the same answers this function gives.
 */
export function pickNotificationTarget(link: unknown): string {
  if (typeof link !== 'string' || !link.startsWith(TODO_TASK_LINK_PREFIX)) return NOTIFICATION_CENTER_URL
  const id = link.slice(TODO_TASK_LINK_PREFIX.length)
  return TASK_ID_PATTERN.test(id) ? `${TODO_TASK_PATH_PREFIX}${encodeURIComponent(id)}` : NOTIFICATION_CENTER_URL
}

export function inkstonePwa(): Plugin {
  return {
    name: 'inkstone:pwa',
    apply: 'build',
    applyToEnvironment: (environment) => environment.name === 'client',
    generateBundle(_options, bundle) {
      const bundleFiles = Object.values(bundle)
        .map((entry) => entry.fileName)
        .filter((fileName) => !fileName.endsWith('.map'))
      const allFiles = [...new Set([
        'index.html',
        ...bundleFiles,
        ...PUBLIC_ASSETS,
      ])].sort()
      const coreFiles = collectCoreFiles(bundle as BuildBundle)

      const hash = createHash('sha256')
      for (const entry of Object.values(bundle).sort((left, right) =>
        left.fileName.localeCompare(right.fileName))) {
        hash.update(entry.fileName)
        hash.update(entry.type === 'chunk' ? entry.code : entry.source)
      }
      for (const fileName of PUBLIC_ASSETS) {
        hash.update(fileName)
        hash.update(readFileSync(rootFile(`./public/${fileName}`)))
      }
      const buildId = hash.digest('hex').slice(0, 16)

      // Shared chunks big enough that most accounts never open one. The threshold is bytes of generated
      // code, which is what the download actually costs; the exclusion list is built from the bundle
      // rather than written by hand, so a chunk that changes hash stays excluded.
      const built = bundle as BuildBundle
      const heavy = Object.values(built)
        .filter((entry): entry is BuildChunk => entry.type === 'chunk')
        .filter((chunk) => !coreFiles.includes(chunk.fileName) && chunk.code.length >= HEAVY_CHUNK_BYTES)
        // A catalog is not a feature: the first screen needs one, so however large it is it stays in the
        // warm-up. Its name comes from the source file rather than from a content hash, which is why it
        // can be recognised here at all.
        .filter((chunk) => !/\/(?:en|zh)-[A-Z]{2}-[\w-]+\.js$/.test(chunk.fileName))
        .map((chunk) => chunk.fileName)

      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: serviceWorkerSource(
          buildId,
          coreFiles.map((fileName) => `/${fileName}`),
          allFiles.map((fileName) => `/${fileName}`),
          onDemandSource(heavy),
        ),
      })
    },
  }
}

function collectCoreFiles(bundle: BuildBundle): string[] {
  const files = new Set<string>(['index.html', ...CORE_PUBLIC_ASSETS])
  const pending = Object.values(bundle)
    .filter((entry): entry is BuildChunk =>
      entry.type === 'chunk' && (entry.isEntry || isCoreLazyChunk(entry)))

  while (pending.length) {
    const chunk = pending.pop()!
    if (files.has(chunk.fileName)) continue
    files.add(chunk.fileName)
    for (const style of chunk.viteMetadata?.importedCss ?? []) files.add(style)
    for (const imported of chunk.imports) {
      const dependency = bundle[imported]
      if (dependency?.type === 'chunk') pending.push(dependency)
    }
  }

  const index = bundle['index.html']
  if (index?.type === 'asset') {
    const html = typeof index.source === 'string'
      ? index.source
      : new TextDecoder().decode(index.source)
    for (const match of html.matchAll(/(?:src|href)=["']\/?([^"'#?]+)["']/g)) {
      const fileName = match[1]
      if (fileName && (bundle[fileName] || CORE_PUBLIC_ASSETS.includes(fileName as never))) {
        files.add(fileName)
      }
    }
  }

  return [...files].sort()
}

function isCoreLazyChunk(chunk: BuildChunk): boolean {
  const moduleId = chunk.facadeModuleId?.replaceAll('\\', '/')
  return Boolean(moduleId && CORE_LAZY_MODULES.some((suffix) => moduleId.endsWith(suffix)))
}

/**
 * The generated service worker splits the bundle three ways: the shell it must have to boot
 * (`CORE_URLS`), everything it may serve offline (`ALL_OFFLINE_URLS`), and the subset of the latter it
 * downloads ahead of time (`WARMUP_URLS`). `ON_DEMAND_PATTERN` is what keeps the third set small — the
 * diagram engines (Pele's per-type chunks, the CodeMirror language
 * bundles) are named there because they are hundreds of kilobytes each and most accounts never open one,
 * so warming them would spend everyone's bandwidth for a few people's benefit. The cost of being on that
 * list is that the first offline visit to a note using one of them shows its source instead of the
 * picture, until it has been opened online once.
 *
 * `auto-` is chart.js's chunk, named after the `chart.js/auto` entry the dynamic import asks for; it is
 * the only built asset whose name begins that way. `mind-elixir` is the mind map engine, reached the
 * same way through `lib/markdown/mindmap/mind-elixir-vendor.ts` — the module is named for the library so
 * this pattern can see it, because a chunk named for the importer (`vendor.ts`) reads as an ordinary
 * vendor bundle and would otherwise join the background download for every visitor.
 *
 * `vendor/excalidraw` is the drawing engine's own file tree, which the bundler cannot see: `vite.config.ts`
 * copies the whole `@zsviczian/excalidraw/prod` directory in as emitted assets, so rollup's dynamic-import
 * closure never claims it and every one of those files would fall into the background download. Measured on
 * a real build: 306 files / 24.08 MiB raw, of which 234 are the Xiaolai Chinese font subsets the project
 * decided not to ship — 87% of the whole warm-up set by bytes, for the few accounts that draw at all. They
 * stay reachable offline the same way as every other on-demand file: the fetch handler caches any
 * `OPTIONAL_URLS` path it serves, so an opened drawing keeps its engine and fonts for the next flight.
 *
 * The fixed names above are the ones that do not move. Everything else is generated per build from the
 * bundle: a shared chunk large enough to be one of the app's heavy features is excluded by the name it was
 * actually emitted under, because that name carries a content hash — a name written here by hand stops
 * matching the moment the chunk changes, which is exactly how the one hand-written chunk name this list
 * used to carry silently fell out of the exclusion.
 */
function onDemandSource(extraNames: readonly string[]): string {
  const fixed = ['pele', 'diagram', 'auto-', 'mind-elixir', 'vendor/excalidraw', '/vendor/pdfjs/', '/vendor/tesseract/', '/rss/', '/memos/', 'MemosApp', 'EmailApp', 'CalendarApp', 'ApiTesterApp', 'NavApp', 'nav-store', 'ClouddriveApp', 'WebsshApp', 'ProjectApp', 'script.worker', 'quickjs-eval']
  const escaped = extraNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return [...fixed, ...escaped].join('|')
}

function serviceWorkerSource(buildId: string, coreUrls: string[], allUrls: string[], onDemand: string): string {
	return `const BUILD_ID = ${JSON.stringify(buildId)}
	const SHELL_CACHE = ${JSON.stringify(`inkstone-shell-${buildId}`)}
	const ASSET_CACHE = ${JSON.stringify(`inkstone-assets-${buildId}`)}
	const EMAIL_CACHE = 'inkstone-email-private'
	const CORE_URLS = ${JSON.stringify(coreUrls)}
	const ALL_OFFLINE_URLS = ${JSON.stringify(allUrls)}
	const OPTIONAL_URLS = ALL_OFFLINE_URLS.filter((url) => !CORE_URLS.includes(url))
	const OPTIONAL_URL_SET = new Set(OPTIONAL_URLS)
	const ON_DEMAND_PATTERN = new RegExp(${JSON.stringify(onDemand)}, 'i')
	const WARMUP_URLS = OPTIONAL_URLS.filter((url) => !ON_DEMAND_PATTERN.test(url))
	const WARMUP_TOTAL = CORE_URLS.length + WARMUP_URLS.length
	const CACHE_META_URL = '/.inkstone-cache-meta'
	const MANIFEST_META_PREFIX = '/.inkstone-offline-manifest/'
	const CURRENT_MANIFEST_URL = MANIFEST_META_PREFIX + BUILD_ID
	// A cached shell may only answer a navigation the network did not answer at all. The wait is long
	// enough that a slow connection still gets the live document, because that document is what names
	// the chunks this deployment actually has; a short timer used to swap in yesterday's shell, whose
	// chunks are gone, on every slow load.
	const NAVIGATION_NETWORK_TIMEOUT_MS = 10000
	const CACHE_FETCH_TIMEOUT_MS = 10000
	const NETWORK_ONLY_EXACT_PATHS = ['/authorize', '/mcp']
	const NETWORK_ONLY_PATH_PREFIXES = ['/api/', '/authorize/', '/mcp/', '/oauth/', '/.well-known/']
	// One tag for every Inkstone push, which is what keeps five schedules from leaving five notices in the
	// tray: a later push replaces the earlier one instead of stacking beside it.
	const PUSH_TAG = 'inkstone-updates'
	const PUSH_COPY = ${JSON.stringify(PUSH_NOTIFICATION_COPY)}
	// The payload is never read, on purpose. See PUSH_NOTIFICATION_COPY above: the shell is empty because
	// nothing may be sent unencrypted, so the notice carries no words that could belong to a note.
	const NOTIFICATION_CENTER_URL = ${JSON.stringify(NOTIFICATION_CENTER_URL)}
	// The same grammar the app reads pointers with, inlined: a notice carrying a todo:<task id> pointer in its
	// own data opens that task, and anything else — no pointer, another app's prefix, a tail that is not an id —
	// is a notice without a destination and goes to the shelf. Never a payload read: see above.
	const TODO_TASK_PATH_PREFIX = ${JSON.stringify(TODO_TASK_PATH_PREFIX)}
	const TODO_TASK_LINK_PREFIX = ${JSON.stringify(TODO_TASK_LINK_PREFIX)}
	const TASK_ID_PATTERN = ${JSON.stringify(TASK_ID_PATTERN.source)}
	let warmPromise = null

self.addEventListener('install', (event) => {
  // Install only prepares the shell that boots this build offline. Full warm-up runs after activation
  // on an idle message instead: hundreds of serial downloads inside install outlive the event's
  // lifetime budget, and a worker discarded mid-install never reaches installed.
  event.waitUntil(cacheCoreResources())
})

self.addEventListener('message', (event) => {
  // Nothing here activates a waiting worker on its own. The page keeps serving the build it booted with
  // until a reader presses the update card, which is the only moment the app knows the reload is wanted;
  // skipWaiting on install would swap the files under a note that is half written.
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting()
    return
  }
  if (event.data?.type === 'GET_OFFLINE_CACHE_STATUS') {
    event.waitUntil(reportOfflineStatus(event.source))
    return
  }
  if (event.data?.type === 'WARM_OFFLINE_CACHE') {
    event.waitUntil(warmOfflineCache())
  }
  if (event.data?.type === 'CLEAR_EMAIL_CACHE') {
    event.waitUntil(caches.delete(EMAIL_CACHE))
  }
})

// A queued project write survives a closed tab. The worker never replays it itself — /api/ is
// deliberately network-only — it wakes an open client, which owns the IndexedDB queue and the replay.
self.addEventListener('sync', (event) => {
  if (event.tag !== 'inkstone-project-outbox') return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    for (const client of clients) client.postMessage({ type: 'PROJECT_OUTBOX_SYNC' })
  }))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys
      .filter((key) => key.startsWith('inkstone-') && key !== SHELL_CACHE && key !== ASSET_CACHE && key !== EMAIL_CACHE)
      .map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('push', (event) => {
  event.waitUntil(showIncomingUpdate())
})

self.addEventListener('notificationclick', (event) => {
  event.waitUntil(revealNoticeTarget(event.notification))
})

function pushCopyForLanguage(language) {
  const tag = String(language || '').toLowerCase()
  return tag.startsWith('zh') ? PUSH_COPY['zh-CN'] : PUSH_COPY['en-US']
}

/**
 * The screen a pressed notice names, or the shelf.
 *
 * The pointer comes off the notice's own data — written here, never off the payload, whose transport is a
 * push service this deployment does not encrypt through. A task id is checked rather than trusted, because
 * the shape the app opens is not something a stored string should be free to decide.
 */
function notificationTarget(notification) {
  const link = notification && notification.data ? notification.data.link : null
  if (typeof link !== 'string' || !link.startsWith(TODO_TASK_LINK_PREFIX)) return NOTIFICATION_CENTER_URL
  const id = link.slice(TODO_TASK_LINK_PREFIX.length)
  if (!new RegExp(TASK_ID_PATTERN).test(id)) return NOTIFICATION_CENTER_URL
  return TODO_TASK_PATH_PREFIX + encodeURIComponent(id)
}

/**
 * Puts the one thing this worker is allowed to say on the screen.
 *
 * event.data is left alone by design, and the reader ends up in the app to find out what arrived: the
 * payload is an empty shell because the sender declares a cipher it does not implement, so a notice that
 * quoted it would be quoting whatever a push service carried in plain text.
 */
async function showIncomingUpdate() {
  const copy = pushCopyForLanguage(self.navigator && self.navigator.language)
  await self.registration.showNotification(copy.title, {
    body: copy.body,
    tag: PUSH_TAG,
    icon: '/pwa-192x192.png',
    data: { intent: 'notification-center' },
  })
}

/**
 * Takes the reader to the screen the notice names, and leaves no copy of the notice behind.
 *
 * With nothing to open but the shelf, an open page is focused and told rather than navigated: reloading a
 * page over a push would cost a note that is half written, and the centre is a drawer the page can put up
 * without moving anybody. A notice that names one task has no such message to lean on — the page that would
 * have to act on it is whichever tab the reader happens to be standing in — so the window itself is moved,
 * and a browser that gives a worker no 'navigate' gets a second window instead of a press that did nothing.
 * The sweep by tag closes what is still up — including a notice an older build left under a different tag
 * scheme, which the browser would otherwise keep showing.
 */
async function revealNoticeTarget(notification) {
  const shown = await self.registration.getNotifications({ tag: PUSH_TAG })
  for (const notice of shown) notice.close()
  if (notification && typeof notification.close === 'function') notification.close()
  const target = notificationTarget(notification)
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const client = windows.find((entry) => {
    try {
      return new URL(entry.url, self.location.origin).origin === self.location.origin
    } catch {
      return false
    }
  })
  if (client) {
    if (target !== NOTIFICATION_CENTER_URL) {
      if (typeof client.navigate === 'function') {
        await client.navigate(target)
        return
      }
      await self.clients.openWindow(target)
      return
    }
    await client.focus()
    client.postMessage({ type: 'OPEN_NOTIFICATION_CENTER' })
    return
  }
  await self.clients.openWindow(target)
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/email/') && !url.pathname.startsWith('/api/email/files/') && !url.pathname.endsWith('/export')) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request)
        const cacheControl = response.headers.get('cache-control') || ''
        if (response.status === 200 && !cacheControl.includes('no-store') && (response.headers.get('content-type') || '').includes('application/json')) {
          try {
            const cache = await caches.open(EMAIL_CACHE)
            await cache.put(request, response.clone())
            const keys = await cache.keys()
            while (keys.length > 200) await cache.delete(keys.shift())
          } catch (error) {
            console.warn('[inkstone] offline email cache write failed:', error)
          }
        }
        return response
      } catch {
        return (await caches.match(request)) || Response.error()
      }
    })())
    return
  }
	  if (
	    url.origin !== self.location.origin ||
	    NETWORK_ONLY_EXACT_PATHS.includes(url.pathname) ||
	    NETWORK_ONLY_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
	  ) return

  // The document itself is network-first and every file behind it is cache-first, and that split is the
  // whole cache policy: a reader with a connection must never be served yesterday's page (the document is
  // what says which build this is), while the files it names are content-hashed and can only ever be the
  // ones this build shipped. The few un-hashed paths — the shell assets, the icons, the feed fixtures —
  // live in a cache named after the build that wrote them, and the activate step deletes every older one, so
  // cache-first cannot outlive a deploy by more than one reload.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), NAVIGATION_NETWORK_TIMEOUT_MS)
      try {
        const response = await fetch(request, { signal: controller.signal, redirect: 'follow' })
        // A response the server gave — including an error status — is this deployment's answer and
        // goes straight back. Only a network that gave no response (offline, aborted, DNS) may read
        // the cached shell; serving it after a 5xx would hand the page an older document that asks
        // for chunks the current deployment no longer serves.
        if (response.redirected) {
          // Cache entries can carry a redirected response flag that navigation requests in manual mode
          // reject; the same is true of a followed redirect arriving here.
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers })
        }
        return response
      } catch {
        // Offline navigations may hang instead of rejecting, so the cached shell is the bounded fallback.
      } finally {
        clearTimeout(timeout)
      }
      try {
        const shell = await caches.open(SHELL_CACHE)
        const cached = await shell.match('/index.html')
        return cached
          ? new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: cached.headers })
          : Response.error()
      } catch {
        return Response.error()
      }
    })())
    return
  }

  // The guard that answers a broken start-up must not be delivered by the thing it exists to recover
  // from. A client whose install keeps failing serves the previous build's boot.js out of the previous
  // build's cache, so the fix that would let it update never reaches it — which is how one dropped
  // connection turned into a page that could never leave an old build. This one path gets the
  // document's own policy, and falls back to the cache so an offline start still has its guard.
  if (url.pathname === '/boot.js') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request)
        // The network answer is used unless it is the app document standing in for a missing file;
        // that HTML cannot run as the guard and must not replace the cached copy either.
        if (!isDocumentFallback(url, response)) return response
      } catch {
        // Offline — the cached guard below is the fallback.
      }
      try {
        const cached = await caches.match(request)
        return cached && !isDocumentFallback(url, cached) ? cached : Response.error()
      } catch {
        return Response.error()
      }
    })())
    return
  }

  // Files behind the document. A content-hashed chunk under /assets/ can only ever be the build that
  // wrote the cache it sits in (activate deletes the previous build's caches), so a cached copy is
  // answered directly: the current page keeps working offline and mid-deploy without waiting for a
  // network that may answer with something else. Everything else is network-first, and the answer
  // must settle either way — a rejected respondWith turns one dropped connection into a failed
  // FetchEvent, and the browser reports the whole navigation as a network error even though the
  // document itself loaded.
  event.respondWith((async () => {
    let cached
    try {
      cached = await caches.match(request, { ignoreSearch: true })
    } catch {
      cached = undefined
    }
    const reusable = cached && !isDocumentFallback(url, cached) ? cached : undefined
    if (reusable && isImmutableAsset(url.pathname)) return reusable
    try {
      const response = await fetch(request)
      if (isDocumentFallback(url, response) || !response.ok) {
        // A file request answered with the app document, or with an error, is a file this deployment
        // does not have. The HTML must never reach a module or stylesheet request — the browser
        // refuses it on MIME grounds. Prefer a valid cached copy of the file; without one, report the
        // miss as 404 so the app's own chunk error can recover instead of caching a page as a script.
        if (reusable) return reusable
        return isDocumentFallback(url, response)
          ? new Response('', { status: 404, statusText: 'Not Found' })
          : response
      }
      if (OPTIONAL_URL_SET.has(url.pathname)) {
        try {
          const assets = await caches.open(ASSET_CACHE)
          await assets.put(url.pathname, response.clone())
        } catch {
          // A full or unavailable cache must not turn a good response into a failed request.
        }
      }
      return response
    } catch {
      if (reusable) return reusable
      return Response.error()
    }
  })())
})

async function cacheCoreResources() {
  const shell = await caches.open(SHELL_CACHE)
  const dropped = []
  const added = []
  let failure = null
  await forEachConcurrent(CORE_URLS, 4, async (url) => {
    try {
      if (await shell.match(url)) return
      let response = null
      if (isImmutableAsset(url)) response = await caches.match(url, { ignoreSearch: true })
      // Reuse reaches across every cache, and install runs before activate deletes the previous build's —
      // so a document someone left under this file's name would be copied forward into the new shell and
      // survive the deploy that was supposed to clear it. Checked exactly like a fresh fetch.
      if (response && isDocumentFallback(url, response)) response = null
      if (!response) {
        try {
          response = await fetchRequired(url)
        } catch (error) {
          // A 404 or an HTML answer means the build is missing at this edge and rejects the install.
          // A dropped or timed-out connection is retried by the background warm-up instead of pinning
          // the client to the previous worker forever.
          if (error && error.refused) throw error
          dropped.push(url)
          return
        }
      }
      await shell.put(url, response.clone())
      added.push(url)
    } catch (error) {
      // Settle the remaining concurrent writers before cleaning up, so a late put cannot land after
      // the rollback and leave a partial shell behind.
      if (!failure) failure = error
    }
  })
  if (failure) {
    // Remove only what this pass wrote: a shared cache name may still hold entries written earlier.
    await Promise.allSettled(added.map((url) => shell.delete(url)))
    throw failure
  }
  if (dropped.length) {
    console.warn('[inkstone] shell left incomplete, the warm-up retries it: ' + dropped.join(', '))
  }
  await shell.put(CACHE_META_URL, new Response(String(Date.now())))
}

function warmOfflineCache() {
  if (!warmPromise) {
    warmPromise = runOfflineWarmup()
      .catch(() => broadcastStatus('error', 0, WARMUP_TOTAL).catch(() => {}))
      .finally(() => {
        warmPromise = null
      })
  }
  return warmPromise
}

async function runOfflineWarmup() {
  // A core file the install skipped because the edge dropped its connection is filled in here, on every
  // trigger the page already gives this function. Ahead of the manifest check below, or a build whose
  // background set is complete would never notice its own shell is short one file.
  await cacheCoreResources()
  const assets = await caches.open(ASSET_CACHE)
  if (await assets.match(CURRENT_MANIFEST_URL)) {
    await broadcastStatus('ready', WARMUP_TOTAL, WARMUP_TOTAL)
    return
  }
  let completed = await countAvailable()
  let processed = 0
  let failed = 0
  await broadcastStatus('preparing', completed, WARMUP_TOTAL)

  // Fill the complete offline cache quietly after the app is ready. A single
  // request at a time plus a short yield keeps foreground traffic responsive.
  // A URL the edge drops is skipped instead of ending the run, because the whole
  // download shares one queue: one reset connection used to abort every file behind
  // it and leave an uncaught rejection in the console. The manifest stays unwritten
  // while anything is missing, so the next pass — on 'online', on tab focus, on a
  // warm-up request — retries just those URLs.
  await forEachConcurrent(WARMUP_URLS, 1, async (url) => {
    try {
      if (isImmutableAsset(url) && await assets.match(url)) return
      let reused = isImmutableAsset(url)
        ? await caches.match(url, { ignoreSearch: true })
        : null
      if (reused && isDocumentFallback(url, reused)) reused = null
      const response = reused || await fetchRequired(url)
      await assets.put(url, response.clone())
      if (!reused) completed++
    } catch {
      failed++
    }
    processed++
    if (processed % 8 === 0) {
      await broadcastStatus('preparing', completed, WARMUP_TOTAL)
    }
    await pauseBackgroundWarmup()
  })
  if (failed) {
    await broadcastStatus('error', completed, WARMUP_TOTAL)
    return
  }
  await writeCurrentManifest(assets)
  await pruneAssetCache(assets)
  await broadcastStatus('ready', WARMUP_TOTAL, WARMUP_TOTAL)
}

async function reportOfflineStatus(target) {
  const assets = await caches.open(ASSET_CACHE)
  const complete = Boolean(await assets.match(CURRENT_MANIFEST_URL))
  const completed = complete ? WARMUP_TOTAL : await countAvailable()
  const message = statusMessage(complete ? 'ready' : 'preparing', completed, WARMUP_TOTAL)
  if (target && 'postMessage' in target) target.postMessage(message)
  else await broadcast(message)
}

async function countAvailable() {
  let count = 0
  const checkUrls = [...CORE_URLS, ...WARMUP_URLS]
  await forEachConcurrent(checkUrls, 8, async (url) => {
    if (await caches.match(url, { ignoreSearch: true })) count++
  })
  return count
}

async function writeCurrentManifest(cache) {
  await cache.put(CURRENT_MANIFEST_URL, new Response(JSON.stringify({
    buildId: BUILD_ID,
    createdAt: Date.now(),
    urls: OPTIONAL_URLS,
  }), { headers: { 'Content-Type': 'application/json' } }))
}

async function pruneAssetCache(cache) {
  const keys = await cache.keys()
  const manifests = []
  for (const request of keys) {
    const path = new URL(request.url).pathname
    if (!path.startsWith(MANIFEST_META_PREFIX)) continue
    try {
      const value = await (await cache.match(request)).json()
      if (Array.isArray(value.urls)) manifests.push(value)
    } catch {
    }
  }
  manifests.sort((left, right) => Number(right.createdAt) - Number(left.createdAt))
  const retained = manifests.slice(0, 2)
  const retainedUrls = new Set(retained.flatMap((manifest) => manifest.urls))
  const retainedBuilds = new Set(retained.map((manifest) => manifest.buildId))

  await Promise.all(keys.map(async (request) => {
    const path = new URL(request.url).pathname
    if (path.startsWith(MANIFEST_META_PREFIX)) {
      const id = path.slice(MANIFEST_META_PREFIX.length)
      if (!retainedBuilds.has(id)) await cache.delete(request)
      return
    }
    if (!retainedUrls.has(path)) await cache.delete(request)
  }))
}

async function fetchRequired(url) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), CACHE_FETCH_TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, { signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
  if (!response.ok) {
    const error = new Error('Failed to cache ' + url + ': HTTP ' + response.status)
    // A core file this build names answering 404 means the edge is serving a different build than the
    // one installing this worker. That is the same mismatch as a document instead of a chunk, and it
    // must reject the install rather than activate a shell whose entry point is missing.
    if (response.status === 404) error.refused = true
    throw error
  }
  if (isDocumentFallback(url, response)) {
    const error = new Error('Refused to cache ' + url + ': the edge answered with the app document')
    // The one failure the shell's caller must not swallow: it is the build being wrong, not the
    // connection being brief. Marked rather than matched by message, so the two can never be confused
    // by a rewording.
    error.refused = true
    throw error
  }
  return response
}

/**
 * A file this build serves is never an HTML document. The asset layer now leaves a missing file as a
 * 404 (not_found_handling = "none", with the Worker serving the app shell for document routes only),
 * but a response that still comes back as the app document — an edge mid-rollout that has the old
 * single-page rule, a preview deployment, a proxy error page — must be treated as a miss: response.ok
 * cannot tell a chunk from the page that replaced it, and caching that page under a .js key is the
 * most damaging mistake available to this worker. The next load would read HTML where a module script
 * belongs, the browser would refuse it on MIME grounds, the entry point's dynamic import would never
 * settle, and the reader would stare at an empty root that survives every reload because the cache is
 * consulted first. So a body that claims to be a document while the URL asked for a file counts as a
 * failed fetch, and the callers handle it like one.
 */
function isDocumentFallback(url, response) {
  const type = response.headers.get('content-type') || ''
  if (!type.toLowerCase().includes('text/html')) return false
  return !new URL(url, self.location.origin).pathname.endsWith('.html')
}

function pauseBackgroundWarmup() {
  return new Promise((resolve) => setTimeout(resolve, 75))
}

function isImmutableAsset(url) {
  return url.startsWith('/assets/')
}

async function forEachConcurrent(values, concurrency, work) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++
      await work(values[index])
    }
  })
  await Promise.all(workers)
}

// What the ready status means, and the page repeats it: every file in the warm-up set is cached. It is not a claim
// about ON_DEMAND_PATTERN files, which this worker only caches when a page asks for one while online, so
// a notice built on this status has to leave the heavy engines out of its promise.
function statusMessage(status, completed, total) {
  return { type: 'OFFLINE_CACHE_STATUS', buildId: BUILD_ID, status, completed, total }
}

async function broadcastStatus(status, completed, total) {
  await broadcast(statusMessage(status, completed, total))
}

async function broadcast(message) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const client of clients) client.postMessage(message)
}
`
}
