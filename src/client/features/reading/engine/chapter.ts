/**
 * Turning one spine item into something safe to put on the page.
 *
 * A book's XHTML is untrusted input: it can carry script, event handlers, `javascript:` targets and
 * references to files that are not in the archive. So every chapter goes through DOMPurify before it
 * reaches the DOM, and only then does this module rewrite its references — sanitising first means the
 * rewriter never has to reason about hostile markup, and the rewriting it does is the boring kind
 * (a path inside the archive becomes a blob URL the browser is allowed to load).
 *
 * Blob URLs are the only way a file inside the archive can reach an `<img>` under this app's CSP, and
 * each one leaks until it is revoked, so everything minted here is registered with a pool the caller
 * owns and tears down when the chapter goes away.
 */
import DOMPurify from 'dompurify'
import type { ZipArchive } from './zip'
import type { EpubPackage } from './epub-package'
import { scopeCss, splitDeclarations } from './css-scope'

export interface ResourcePool {
  /** A loadable URL for a package member, minted once per path. */
  urlFor(path: string): Promise<string>
  /** The URL already minted for a path, for a caller that cannot await. */
  cached(path: string): string | undefined
  revokeAll(): void
}

export interface PreparedChapter {
  /** Sanitized, reference-rewritten HTML for the chapter's body. */
  html: string
  /** A cloned node tree for direct mounting without parsing the serialized HTML again. */
  fragment: DocumentFragment
  /** The chapter's own styles, confined to the reader container and with its files resolved. */
  css: string
  /** The first heading, which is what the contents panel and the reading note both want. */
  heading: string
  /** Characters of prose the chapter holds — the weight progress is divided by. */
  textLength: number
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp',
  css: 'text/css', otf: 'font/otf', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
}

export function mediaTypeFor(pkg: EpubPackage, path: string): string {
  const declared = pkg.byPath.get(path)?.mediaType
  if (declared) return declared
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
}

export function createResourcePool(archive: ZipArchive, pkg: EpubPackage): ResourcePool {
  const urls = new Map<string, string>()
  return {
    async urlFor(path) {
      const existing = urls.get(path)
      if (existing) return existing
      const bytes = await archive.read(path)
      const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: mediaTypeFor(pkg, path) }))
      urls.set(path, url)
      return url
    },
    cached: (path) => urls.get(path),
    revokeAll() {
      urls.forEach((url) => URL.revokeObjectURL(url))
      urls.clear()
    },
  }
}

/** Directory of a package path — what a relative reference inside that file resolves against. */
export function parentDir(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at)
}

/** Resolve a reference written inside a package file into the archive's own path vocabulary. */
export function joinPackagePath(baseDir: string, target: string): string {
  const clean = target.split('#')[0].split('?')[0]
  const segments = `${baseDir}/${clean}`.split('/')
  const out: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') out.pop()
    else out.push(segment)
  }
  try {
    return decodeURIComponent(out.join('/'))
  } catch {
    return out.join('/')
  }
}

const EXTERNAL = /^(https?|mailto|tel):/i
const UNSAFE = /^(javascript|data|blob|filesystem|vbscript):/i

function isExternalOrUnsafe(value: string): boolean {
  return EXTERNAL.test(value) || UNSAFE.test(value.trim())
}

const INLINE_URL = /url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi
const SAFE_INLINE_URL = /^(?:data|blob):/i
const PROTOCOL_RELATIVE_OR_HTTP = /^(?:https?:)?\/\//i
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i
const MAX_INLINE_Z_INDEX = 1000

/** Every `url(...)` inside a style attribute's text, quotes removed. */
function inlineStyleUrls(style: string): string[] {
  return [...style.matchAll(INLINE_URL)].map((match) => (match[2] ?? '').trim())
}

/** A reference that names a member of the archive rather than a scheme, a fragment or an external host. */
function isPackageRelative(raw: string): boolean {
  if (!raw || raw.startsWith('#') || raw.startsWith('//')) return false
  return !SAFE_INLINE_URL.test(raw) && !ANY_SCHEME.test(raw)
}

export interface InlineStyleOptions {
  allowExternalImages: boolean
  /** Blob URL already minted for a package-relative URL, or null when it cannot be loaded. */
  urlFor: (raw: string) => string | null
}

/**
 * Reduce an element's `style` attribute to declarations that cannot phone home or cover the reader.
 *
 * DOMPurify keeps `style`, so an EPUB can otherwise carry `background-image: url(https://…)` past the
 * external-image switch, and `position: fixed; z-index: 99999` past the reader's own layering. A
 * declaration that names a blocked URL is dropped whole rather than patched to `none`, so the rest of
 * the shorthand (`no-repeat center/cover`) cannot keep painting something the author did not intend.
 */
export function sanitiseInlineStyle(style: string, options: InlineStyleOptions): string {
  const kept: string[] = []
  for (const declaration of splitDeclarations(style)) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (!property || !value) continue
    if (property === 'position' && /^(?:fixed|sticky)\b/i.test(value)) continue
    if (property === 'z-index') {
      const level = Number(value)
      if (Number.isFinite(level) && level > MAX_INLINE_Z_INDEX) continue
    }
    let drop = false
    const rewritten = value.replace(INLINE_URL, (whole, _quote: string, raw: string) => {
      const url = raw.trim()
      if (!url || url.startsWith('#') || SAFE_INLINE_URL.test(url)) return whole
      if (PROTOCOL_RELATIVE_OR_HTTP.test(url)) {
        if (!options.allowExternalImages) drop = true
        return whole
      }
      if (ANY_SCHEME.test(url)) {
        drop = true
        return whole
      }
      const replacement = options.urlFor(url)
      if (!replacement) {
        drop = true
        return whole
      }
      return `url("${replacement}")`
    })
    if (drop) continue
    kept.push(`${property}: ${rewritten}`)
  }
  return kept.join('; ')
}

/** Prepare one element's inline style: mint blob URLs for in-archive references, then sanitise. */
async function rewriteInlineStyle(
  element: Element,
  style: string,
  baseDir: string,
  pool: ResourcePool,
  available: (path: string) => boolean,
  allowExternalImages: boolean,
): Promise<void> {
  const local = new Map<string, string>()
  for (const raw of inlineStyleUrls(style)) {
    if (!isPackageRelative(raw)) continue
    const target = joinPackagePath(baseDir, raw)
    if (!available(target)) continue
    try {
      local.set(raw, await pool.urlFor(target))
    } catch {
      // A missing ornament: the declaration that named it is dropped below, never left as a live URL.
    }
  }
  const cleaned = sanitiseInlineStyle(style, {
    allowExternalImages,
    urlFor: (raw) => local.get(raw) ?? null,
  })
  if (cleaned) element.setAttribute('style', cleaned)
}

/**
 * Point every in-archive reference at a blob URL.
 *
 * The rewrite is deliberately second-best-effort: an element whose file the archive does not hold
 * keeps its original relative href, which the browser then resolves against the app's own origin —
 * so a missing member has to be *cleared* rather than left alone.
 */
async function rewriteReferences(
  root: HTMLElement,
  baseDir: string,
  pool: ResourcePool,
  available: (path: string) => boolean,
  allowExternalImages: boolean,
): Promise<void> {
  const pending: Promise<void>[] = []
  for (const element of Array.from(root.querySelectorAll<Element>('*'))) {
    const tag = element.tagName.toLowerCase()
    // Legacy presentational attribute: paints a remote image with no CSS involved, and no book needs it
    // when a stylesheet can say the same thing through the sanitised path below.
    element.removeAttribute('background')
    const style = element.getAttribute('style')
    if (style !== null) {
      element.removeAttribute('style')
      pending.push(rewriteInlineStyle(element, style, baseDir, pool, available, allowExternalImages))
    }
    for (const name of ['src', 'href', 'xlink:href', 'poster'] as const) {
      const value = element.getAttribute(name)
      if (!value) continue
      if (value.startsWith('#')) {
        // An anchor inside this chapter is the reader's jump too. Left to the browser it would scroll
        // the words into view on its own and leave the page counter saying the page the reader was on.
        if ((tag === 'a' || tag === 'area') && value.length > 1) {
          element.setAttribute('data-reader-fragment', value.slice(1))
          element.setAttribute('href', '#')
        }
        continue
      }
      if (UNSAFE.test(value.trim())) {
        element.removeAttribute(name)
        continue
      }
      if (EXTERNAL.test(value)) {
        if (tag === 'a' || tag === 'area') {
          element.setAttribute('target', '_blank')
          element.setAttribute('rel', 'noopener noreferrer')
        } else if (!allowExternalImages && /^(https?):/i.test(value)) {
          element.removeAttribute(name)
        }
        continue
      }
      const target = joinPackagePath(baseDir, value)
      if (!available(target)) {
        element.removeAttribute(name)
        continue
      }
      if (tag === 'a' || tag === 'area') {
        // Cross-chapter navigation is the reader's job: the target rides along as data so the click
        // handler can resolve it to a position without the browser ever touching the address bar.
        element.setAttribute('data-reader-href', target)
        const hash = value.indexOf('#')
        const fragment = hash >= 0 ? value.slice(hash + 1) : ''
        if (fragment) element.setAttribute('data-reader-fragment', fragment)
        element.setAttribute('href', '#')
        continue
      }
      if (tag === 'img' || tag === 'image' || tag === 'source' || tag === 'track') {
        // Media is laid out before its bytes arrive, so a placeholder keeps the box from collapsing
        // and the real URL replaces it as soon as the archive hands the member over.
        element.setAttribute(name, 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==')
        pending.push(pool.urlFor(target).then((url) => {
          element.setAttribute(name, url)
        }).catch(() => {
          element.remove()
        }))
      } else {
        element.removeAttribute(name)
      }
    }
    const srcset = element.getAttribute('srcset')
    if (srcset) {
      const candidates = srcset.split(',').map((part) => part.trim().split(/\s+/)[0]).filter(Boolean)
      const usable = candidates.map((one) => joinPackagePath(baseDir, one)).filter(available)
      if (usable.length) {
        element.setAttribute('srcset', '')
        // An enhancement that did not arrive, not a failure that was hidden: `srcset` was blanked above and
        // stays blank, so the element paints from its own `src` — which that attribute's own handler either
        // resolved or took the element out of the page. Nothing about the chapter reads worse than a picture
        // at one resolution instead of several.
        pending.push(Promise.all(usable.map((one) => pool.urlFor(one))).then((urls) => {
          element.setAttribute('srcset', urls.join(', '))
        }).catch(() => {}))
      } else {
        element.removeAttribute('srcset')
      }
    }
  }
  await Promise.all(pending)
}

/**
 * Confine a stylesheet to the reader and hand back its files as loadable URLs.
 *
 * The scoper runs first with paths left intact (it is synchronous work over text), then every
 * reference it preserved is swapped for a blob URL — which is the part that has to wait for the
 * archive.
 */
const MAX_IMPORT_DEPTH = 3

async function prepareSheet(
  path: string,
  text: string,
  pool: ResourcePool,
  scope: string,
  load: (path: string) => Promise<string>,
  allowExternalImages: boolean,
  depth = 0,
): Promise<string> {
  const baseDir = parentDir(path)
  const scoped = await scopeCss(text, {
    scope,
    resolveUrl: (url) => (isExternalOrUnsafe(url) ? url : joinPackagePath(baseDir, url)),
    // A book whose sheets import each other in a ring would otherwise recurse until the stack gives
    // out, and the reader would see a spinner rather than a page.
    resolveImport: depth >= MAX_IMPORT_DEPTH ? undefined : async (target) => {
      if (isExternalOrUnsafe(target)) return null
      const imported = await load(target).catch(() => '')
      if (!imported) return null
      return prepareSheet(target, imported, pool, scope, load, allowExternalImages, depth + 1)
    },
  }, path)
  return resolveSheetUrls(scoped, pool, allowExternalImages)
}

async function resolveSheetUrls(css: string, pool: ResourcePool, allowExternalImages: boolean): Promise<string> {
  const targets = [...new Set([...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)]
    .map((match) => match[1] ?? '')
    .filter((url) => url && !isExternalOrUnsafe(url)))]
  const remoteTargets = allowExternalImages ? [] : [...css.matchAll(/url\(\s*["']?(https?:[^"')]+)["']?\s*\)/gi)]
    .map((match) => match[1] ?? '')
    .filter(Boolean)
  if (!targets.length && !remoteTargets.length) return css
  const urls = await Promise.all(targets.map(async (target) => {
    try {
      return [target, await pool.urlFor(target)] as const
    } catch {
      return [target, ''] as const
    }
  }))
  let out = css
  for (const [target, url] of urls) {
    out = out.split(`url("${target}")`).join(`url("${url}")`)
    out = out.split(`url(${target})`).join(`url("${url}")`)
    out = out.split(`url('${target}')`).join(`url("${url}")`)
  }
  for (const target of remoteTargets) {
    out = out.split(`url("${target}")`).join('url("")')
    out = out.split(`url(${target})`).join('url("")')
    out = out.split(`url('${target}')`).join('url("")')
  }
  return out
}

export interface ChapterSource {
  pkg: EpubPackage
  archive: ZipArchive
  pool: ResourcePool
}

/** Read, sanitize and prepare one spine item. Null when the archive does not actually hold it. */
export async function prepareChapter(
  source: ChapterSource,
  slot: number,
  scope: string,
  options: { allowExternalImages: boolean },
): Promise<PreparedChapter | null> {
  const { pkg, archive, pool } = source
  const item = pkg.spine[slot]
  if (!item) return null
  const path = item.item.href
  let raw: string
  try {
    raw = await archive.readText(path)
  } catch {
    return null
  }
  const baseDir = parentDir(path)
  const parsed = new DOMParser().parseFromString(raw, 'text/html')
  const load = (target: string) => archive.readText(target)

  const sheets: string[] = []
  const seen = new Set<string>()
  for (const link of Array.from(parsed.head?.querySelectorAll('link') ?? [])) {
    if ((link.getAttribute('rel') ?? '').toLowerCase() !== 'stylesheet') continue
    const href = link.getAttribute('href')
    if (!href || isExternalOrUnsafe(href)) continue
    const sheetPath = joinPackagePath(baseDir, href)
    if (seen.has(sheetPath)) continue
    seen.add(sheetPath)
    const text = await load(sheetPath).catch(() => '')
    sheets.push(await prepareSheet(sheetPath, text, pool, scope, load, options.allowExternalImages))
  }
  for (const style of Array.from(parsed.head?.querySelectorAll('style') ?? [])) {
    sheets.push(await prepareSheet(`${path}#style${sheets.length}`, style.textContent ?? '', pool, scope, load, options.allowExternalImages))
  }

  const sanitized = DOMPurify.sanitize(parsed.body?.innerHTML ?? '', {
    USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
    ALLOW_DATA_ATTR: true,
    FORBID_TAGS: ['form', 'input', 'textarea', 'button', 'select', 'iframe', 'object', 'embed', 'base', 'meta', 'link', 'style', 'script'],
    FORBID_ATTR: ['onerror', 'onload', 'formaction', 'ping'],
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment

  const host = document.createElement('div')
  host.append(sanitized)
  await rewriteReferences(host, baseDir, pool, (target) => pkg.byPath.has(target) || archive.has(target), options.allowExternalImages)

  const heading = host.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.trim()
    || parsed.querySelector('title')?.textContent?.trim()
    || ''
  const html = host.innerHTML
  const textLength = host.textContent?.length ?? 0
  const fragment = document.createDocumentFragment()
  fragment.append(...Array.from(host.childNodes))
  return {
    html,
    fragment,
    css: sheets.join('\n'),
    heading,
    textLength,
  }
}
