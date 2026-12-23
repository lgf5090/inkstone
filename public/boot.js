;(function () {
  try {
    var raw = localStorage.getItem('inkstone.ui')
    var saved = raw ? JSON.parse(raw) : null
    var pref = (saved && saved.theme) || 'system'
    var accent = (saved && saved.accent) || 'cinnabar'
    var background = saved && saved.background === 'white' ? 'white' : 'paper'
    var dark =
      pref === 'dark' ||
      (pref === 'system' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches)
    var root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.accent = accent
    root.dataset.background = background
    var storedLocale = localStorage.getItem('inkstone-locale')
    var locale =
      storedLocale === 'zh-CN' || storedLocale === 'en-US'
        ? storedLocale
        : saved && (saved.language === 'zh-CN' || saved.language === 'en-US')
          ? saved.language
          : navigator.language.toLowerCase().startsWith('zh')
            ? 'zh-CN'
            : 'en-US'
    root.lang = locale
    document.title = 'Inkstone'
    var description = document.querySelector('meta[name="description"]')
    if (description) {
      description.content = 'A private, self-hosted Markdown notebook built on Cloudflare.'
    }
    if (saved && saved.fontScale) {
      root.style.setProperty('--prose-size', saved.fontScale + 'px')
    }
    window.EXCALIDRAW_ASSET_PATH = '/vendor/excalidraw/'
  } catch (e) {

  }
})()

;(function () {
  // A deploy replaces every content-hashed chunk, so a document that came out of a cache one build
  // behind names files the server no longer has. The missing module fails its MIME check, and nothing
  // renders: the start-up overlay pulses forever. This file is a plain script the document loads
  // before any module, so it still runs when the module graph is the thing that broke — the only place
  // a start-up failure can be answered. A plain reload gets the current document when the shell was
  // merely cached; when a service worker or an old build cache keeps returning the stale document, a
  // reload alone stays on the same page for ever, so the second attempt first removes that state.
  var RECOVERY_KEY = 'inkstone.boot-recovery'
  // Where the bundler emits this build's modules — Vite's `build.assetsDir`, which the build leaves at
  // its default. A module outside it is not one of the app's chunks, whatever injected it.
  var APP_ASSET_PATH = '/assets/'
  // The locale catalog cannot carry this copy: it is one of the files a stale document loses, and
  // the message has to be readable exactly when the catalog is not.
  var FAILURE_COPY = {
    'en-US': {
      title: 'Inkstone could not start',
      detail: 'This page was loaded from an older version of the app. Reload to get the current one.',
      action: 'Reload',
    },
    'zh-CN': {
      title: 'Inkstone 没能启动',
      detail: '这个页面来自旧版本，重新加载可以取到当前版本。',
      action: '重新加载',
    },
  }
  var booted = false
  var installed = Boolean(window.__inkstoneBoot)
  // The origin this document's own files come from, resolved once for the handler below to compare
  // a failing script against.
  var appOrigin = (function () {
    try {
      return new URL(document.baseURI).origin
    } catch (e) {
      return null
    }
  })()

  // Only a module this document asked for can be "the build that went away". Everything else that
  // fires a script `error` — the analytics beacon Cloudflare's edge appends to the HTML, which a
  // content blocker kills on its own before CSP is even consulted, an extension's file, something a
  // proxy injected — is not fetched back by reloading this document. Read as a missing chunk it spent
  // the reload guard before the app had a chance to boot, and the load after it was answered with
  // "this page came from an older version", a message no reload, soft or hard, could satisfy, because
  // nothing was stale.
  function isAppChunk(element) {
    if (element.type !== 'module') return false
    var src = element.src
    // A module element with no `src` never fetches, so it can only be one the app itself wrote.
    if (!src) return true
    try {
      var url = new URL(src, document.baseURI)
      return url.origin === appOrigin && url.pathname.indexOf(APP_ASSET_PATH) === 0
    } catch (e) {
      return false
    }
  }

  // 0: nothing tried yet. 1: one plain reload was tried. 2: the stale client state was cleared and
  // the page reloaded. A browser that refuses session storage cannot prove it has already tried, so
  // it is answered with the message rather than a loop it cannot remember having started.
  function recoveryStage() {
    try {
      var value = sessionStorage.getItem(RECOVERY_KEY)
      return value === '1' || value === '2' ? Number(value) : 0
    } catch (e) {
      return 2
    }
  }

  function setRecoveryStage(stage) {
    try {
      if (stage) sessionStorage.setItem(RECOVERY_KEY, String(stage))
      else sessionStorage.removeItem(RECOVERY_KEY)
    } catch (e) {

    }
  }

  // A page that cannot boot has nothing worth preserving: the service worker that answers its
  // navigations and the build caches that served this document are exactly what keeps the old build
  // in place, and the worker is waiting for a page that will never run to tell it to take over. While
  // this document is uncontrolled, unregistering the worker and dropping this origin's Inkstone caches
  // makes the next load a network read of the current deployment. Every step is best-effort: a missing
  // API or a rejected promise must still let the reload happen.
  function clearStaleClientState() {
    var jobs = []
    try {
      var sw = navigator.serviceWorker
      if (sw && typeof sw.getRegistrations === 'function') {
        jobs.push(sw.getRegistrations().then(function (registrations) {
          return Promise.all(registrations.map(function (registration) {
            return registration.unregister()
          }))
        }))
      }
    } catch (e) {

    }
    try {
      if (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function') {
        jobs.push(caches.keys().then(function (keys) {
          return Promise.all(keys.filter(function (key) {
            return key.indexOf('inkstone-') === 0
          }).map(function (key) {
            return caches.delete(key)
          }))
        }))
      }
    } catch (e) {

    }
    return Promise.all(jobs).then(function () {

    }, function () {

    })
  }

  function showFailure() {
    // A module script in the head can fail before the body exists, and the overlay is in the body:
    // waiting for it keeps the message in the document the visitor is looking at.
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', showFailure, { once: true })
      return
    }
    var boot = document.getElementById('boot')
    if (!boot) {
      boot = document.createElement('div')
      boot.id = 'boot'
      document.body.appendChild(boot)
    }
    // The overlay is hidden from assistive technology while it is only decoration; the message is
    // the one thing on the page now, so it has to be announced and its button reachable.
    boot.removeAttribute('aria-hidden')
    var copy = FAILURE_COPY[document.documentElement.lang] || FAILURE_COPY['en-US']
    var panel = document.createElement('div')
    panel.className = 'boot-failure'
    panel.setAttribute('role', 'alert')
    var title = document.createElement('p')
    title.className = 'boot-failure-title'
    title.textContent = copy.title
    var detail = document.createElement('p')
    detail.className = 'boot-failure-detail'
    detail.textContent = copy.detail
    var action = document.createElement('button')
    action.type = 'button'
    action.className = 'boot-failure-action'
    action.textContent = copy.action
    action.addEventListener('click', function () {
      // The guard exists to stop this page from reloading itself in a loop. A click is the visitor
      // asking for a real second try, so it has to be answered with one: left spent, the reload
      // landed straight back on this panel and the button could never do the thing it promises.
      setRecoveryStage(0)
      location.reload()
    })
    panel.appendChild(title)
    panel.appendChild(detail)
    panel.appendChild(action)
    boot.replaceChildren(panel)
    action.focus()
  }

  function fail() {
    var stage = recoveryStage()
    if (stage === 0) {
      setRecoveryStage(1)
      location.reload()
      return
    }
    if (stage === 1) {
      // The reload did not change the page, so the document is coming back from something this tab
      // keeps — its service worker or a build cache. Remove that state, then load once more.
      setRecoveryStage(2)
      clearStaleClientState().then(function () {
        location.reload()
      })
      return
    }
    showFailure()
  }

  window.__inkstoneBoot = {
    fail: fail,
    booted: function () {
      return booted
    },
    ready: function () {
      booted = true
      // Cleared once the current document rendered, so the next deploy recovers the same way
      // instead of finding this tab's guard already used.
      setRecoveryStage(0)
    },
  }

  // An entry chunk that cannot be fetched, or that comes back as HTML, fires `error` on its own
  // element and never produces the promise `start()` awaits — no rejection for the app to catch.
  // Once the app is up this listener steps aside, so a feature's third-party script (the drawing
  // engine's) failing later is not answered with a page reload. The listener reads the recovery
  // object off `window` rather than closing over one, so a re-install in a test replaces the state
  // it consults instead of leaving a second, stale copy behind.
  if (!installed) {
    window.addEventListener('error', function (event) {
      var target = event.target
      if (!target || target.tagName !== 'SCRIPT') return
      if (!isAppChunk(target)) return
      var recovery = window.__inkstoneBoot
      if (!recovery || recovery.booted()) return
      recovery.fail()
    }, true)
    // A lazy chunk a newer deployment replaced fails its dynamic import *after* the app is up, so the
    // listener above has already stepped aside. Vite announces exactly that as `vite:preloadError`; the
    // same one-reload guard answers it, and a deployment that is genuinely broken still ends at the
    // panel instead of reloading forever. `preventDefault` stops Vite from rethrowing into the feature's
    // error boundary, which is a dead end for a tab that has been open since the last release.
    window.addEventListener('vite:preloadError', function (event) {
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      var recovery = window.__inkstoneBoot
      if (recovery) recovery.fail()
    })
  }
})()
