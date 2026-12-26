import { parseFrontMatter } from '@shared/markdown-utils'
import { api } from '../api'
import { t } from '../i18n'
import { useNotes } from '../../store/notes'
import { findNoteByTitle } from '../../store/notes-selectors'
import { decodeDataValue } from './data-attr'
import type { Attachment } from '@shared/types'
import type { WikiTarget } from './renderer'
import { attachmentFileName, isAttachmentTarget, parseEmbedSize, renderAttachmentEmbed } from './attachments'
import { getOfflineAttachmentObjectUrl } from '../offline-attachments'
import { chatEmbedId, renderChatEmbed } from './chat-embed'
import { parseWikiTarget, renderMarkdown } from './renderer'
import { registerFenceBodies } from './fence-bodies'
import { isMindmapDocumentBody, isMindmapDocumentTitle, mindmapDocumentAsFence } from './mindmap/document'
import type { FenceBodies } from './fence-bodies'

export interface EmbedAttachment {
  filename: string
  mime: string
  url: string
  size: number
  width: number | null
  height: number | null
}

interface ResolveOptions {
  currentContent: string
  currentTitle: string
  isCurrent?: () => boolean
  /**
   * Which targets a surface may expand. A public page names the notes it is allowed to show — the
   * published ones — so an embed of a private note becomes the ordinary "not found" notice instead of
   * being painted into markup that leaves the owner's workspace. It runs before the chat and attachment
   * branches, because those are also external reads a public surface must name.
   */
  allowTarget?: (target: ReturnType<typeof parseWikiTarget>) => boolean
  /** Where a public page gets an attachment: a mapped blog asset instead of the owner's file API. */
  resolveAttachment?: (name: string) => EmbedAttachment | null
}

interface ResolveContext extends ResolveOptions {
  rendered: number
  totalChars: number
  rootScope: EmbedScope
}

interface EmbedScope {
  content: string
  title: string
  identity: string
}

interface ResolvedEmbed {
  markdown: string
  label: string
  scope: EmbedScope
  signature: string
}

const MAX_DEPTH = 4
const MAX_EMBEDS = 24
const MAX_TOTAL_CHARS = 2_000_000

/**
 * Embed bodies live in the note store, but every debounced preview re-ran the full render
 * pipeline (parse + markdown-it + sanitize) per embed, and the per-call fetch cache made two
 * panes embedding the same note ask the network twice. Both caches are exact: a key is only
 * reused while the markdown it was built from is still identical.
 */
const RENDERED_EMBED_CACHE_MAX = 64
const renderedEmbeds = new Map<string, { markdown: string; html: string; fences: FenceBodies }>()
const pendingEmbedFetches = new Map<string, Promise<string>>()

function renderEmbedMarkdown(signature: string, markdown: string): { html: string; fences: FenceBodies } {
  const cached = renderedEmbeds.get(signature)
  if (cached && cached.markdown === markdown) return cached
  const rendered = renderMarkdown(markdown)
  if (cached) renderedEmbeds.delete(signature)
  if (renderedEmbeds.size >= RENDERED_EMBED_CACHE_MAX) renderedEmbeds.clear()
  const entry = { markdown, html: rendered.html, fences: rendered.fences }
  renderedEmbeds.set(signature, entry)
  return entry
}

async function fetchEmbedContent(noteId: string): Promise<string> {
  const existing = pendingEmbedFetches.get(noteId)
  if (existing) return await existing
  const request = api.notes.get(noteId).then((note) => note.content)
  pendingEmbedFetches.set(noteId, request)
  void request.catch(() => null).then(() => {
    if (pendingEmbedFetches.get(noteId) === request) pendingEmbedFetches.delete(noteId)
  })
  return await request
}


export async function resolveNoteEmbeds(root: HTMLElement, options: ResolveOptions): Promise<void> {
  const rootScope: EmbedScope = {
    content: options.currentContent,
    title: options.currentTitle,
    identity: `current:${normalize(options.currentTitle)}`,
  }
  const context: ResolveContext = {
    ...options,
    rendered: 0,
    totalChars: 0,
    rootScope,
  }
  await resolveWithin(root, context, 0, new Set([`${rootScope.identity}##`]), rootScope)
}

const pendingAttachmentFetches = new Map<string, Promise<Attachment | null>>()

async function fetchAttachmentByName(name: string): Promise<Attachment | null> {
  const key = name.toLowerCase()
  const existing = pendingAttachmentFetches.get(key)
  if (existing) return await existing
  const request = api.files.byName(name).then((result) => result.files[0] ?? null)
  pendingAttachmentFetches.set(key, request)
  void request.catch(() => null).then(() => {
    if (pendingAttachmentFetches.get(key) === request) pendingAttachmentFetches.delete(key)
  })
  return await request
}

function renderProjectBoardEmbed(embed: HTMLElement, boardId: string, viewId: string, alias: string | null): void {
  const body = embed.querySelector<HTMLElement>('.note-embed-body')
  if (!body) return
  const frame = document.createElement('iframe')
  frame.src = `/project/boards/${encodeURIComponent(boardId)}/embed/${encodeURIComponent(viewId)}`
  frame.title = alias || t('project.title')
  frame.className = 'h-[480px] w-full border-0'
  frame.loading = 'lazy'
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox')
  body.replaceChildren(frame)
  body.removeAttribute('aria-busy')
  embed.classList.remove('loading', 'error')
  embed.classList.add('ready')
  const head = embed.querySelector<HTMLElement>('.note-embed-head')
  if (head) head.textContent = alias || t('project.title')
}

async function resolveAttachmentEmbed(
  embed: HTMLElement,
  target: WikiTarget,
  context: ResolveContext,
): Promise<void> {
  try {
    const name = attachmentFileName(target.noteTitle)
    const mapped = context.resolveAttachment?.(name) ?? null
    const file: Attachment | null = mapped
      ? {
          id: `blog:${name}`,
          noteId: null,
          filename: mapped.filename,
          mime: mapped.mime,
          url: mapped.url,
          size: mapped.size,
          width: mapped.width,
          height: mapped.height,
          createdAt: 0,
        }
      : await fetchAttachmentByName(name)
    if (!file) {
      showError(embed, t("markdown.embedded_note_not_found"))
      return
    }
    const cachedUrl = file.id.startsWith('blog:') ? null : await getOfflineAttachmentObjectUrl(file.id)
    if (cachedUrl) {
      renderAttachmentEmbed(embed, { ...file, url: cachedUrl }, parseEmbedSize(target.alias))
      return
    }
    if (/\/api\/files\//.test(file.url) && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const body = embed.querySelector<HTMLElement>('.note-embed-body')
      if (body) {
        const missing = document.createElement('span')
        missing.className = 'attachment-offline-missing'
        missing.textContent = t('notes.attachment_not_cached_offline')
        body.replaceChildren(missing)
      }
      embed.classList.remove('loading', 'error')
      embed.classList.add('ready')
      return
    }
    renderAttachmentEmbed(embed, file, parseEmbedSize(target.alias))
  } catch {
    showError(embed, t("markdown.could_not_load_embedded_content"))
  }
}

async function resolveWithin(
  root: HTMLElement,
  context: ResolveContext,
  depth: number,
  ancestors: Set<string>,
  scope: EmbedScope,
): Promise<void> {
  const embeds = [...root.querySelectorAll<HTMLElement>('[data-embed-target]')].filter(
    (element) => !element.closest('.note-embed-body') || element.closest('.note-embed-body') === root,
  )
  for (const embed of embeds) {
    if (context.isCurrent && !context.isCurrent()) return
    if (++context.rendered > MAX_EMBEDS || depth >= MAX_DEPTH) {
      showError(embed, t("markdown.embed_nesting_limit_reached"))
      continue
    }

    const raw = decodeDataValue(embed.dataset.embedTarget)
    const target = parseWikiTarget(raw)
    if (context.allowTarget && !context.allowTarget(target)) {
      showError(embed, t("markdown.embedded_note_not_found"))
      continue
    }
    const projectView = /^project\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/.exec(target.noteTitle)
    if (projectView) {
      renderProjectBoardEmbed(embed, projectView[1]!, projectView[2]!, target.alias)
      continue
    }
    // A conversation is not a note: it has no body to embed, and the box is filled from the API.
    const conversationId = chatEmbedId(target.noteTitle)
    if (conversationId) {
      try {
        if (await renderChatEmbed(embed, conversationId, target.alias) === 'missing')
          showError(embed, t('markdown.chat_embed_missing'))
      } catch {
        showError(embed, t('markdown.could_not_load_embedded_content'))
      }
      continue
    }
    if (isAttachmentTarget(target.noteTitle)) {
      await resolveAttachmentEmbed(embed, target, context)
      continue
    }
    const example = embed.closest<HTMLElement>('[data-markdown-example]')
    const exampleSource = decodeDataValue(example?.dataset.markdownExample)
    const targetScope = exampleSource
      ? {
          content: exampleSource,
          title: scope.title,
          identity: `${context.rootScope.identity}:example:${example?.dataset.markdownExampleId ?? 'local'}`,
        }
      : scope

    try {
      const resolved = await resolveTarget(target, context, targetScope)
      if (!resolved) {
        showError(embed, t("markdown.embedded_note_not_found"))
        continue
      }
      if (ancestors.has(resolved.signature)) {
        showError(embed, t("markdown.embed_nesting_limit_reached"))
        continue
      }
      context.totalChars += resolved.markdown.length
      if (context.totalChars > MAX_TOTAL_CHARS) {
        showError(embed, t("markdown.embedded_content_is_too_large"))
        continue
      }

      const body = embed.querySelector<HTMLElement>('.note-embed-body')
      const head = embed.querySelector<HTMLElement>('.note-embed-head')
      if (!body) continue
      const rendered = renderEmbedMarkdown(resolved.signature, resolved.markdown)
      body.innerHTML = rendered.html
      // The embed's own fence bodies come from its own render, and a board or a chart inside it is
      // keyed by that render's numbering. Registering the set on the body means the walk up from a
      // block in here finds this set before the one the host carrying the embed registered.
      registerFenceBodies(body, rendered.fences)
      body.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox').forEach((input) => {
        input.disabled = true
        input.removeAttribute('data-task-line')
        input.setAttribute('aria-label', t("markdown.tasks_in_embedded_notes_are_read_only"))
      })
      body.removeAttribute('aria-busy')
      embed.classList.remove('loading', 'error')
      embed.classList.add('ready')
      if (head) {
        head.textContent = target.alias || resolved.label
        head.dataset.wikilink = target.raw
        head.setAttribute('role', 'link')
        head.setAttribute('tabindex', '0')
      }

      const nextAncestors = new Set(ancestors)
      nextAncestors.add(resolved.signature)
      await resolveWithin(body, context, depth + 1, nextAncestors, resolved.scope)
    } catch {
      showError(embed, t("markdown.could_not_load_embedded_content"))
    }
  }
}

async function resolveTarget(
  target: ReturnType<typeof parseWikiTarget>,
  context: ResolveContext,
  scope: EmbedScope,
): Promise<ResolvedEmbed | null> {
  let content: string
  let title: string
  let identity: string
  if (!target.noteTitle || normalize(target.noteTitle) === normalize(scope.title)) {
    content = scope.content
    title = scope.title || t("common.current_note")
    identity = scope.identity
  } else if (normalize(target.noteTitle) === normalize(context.rootScope.title)) {
    content = context.rootScope.content
    title = context.rootScope.title || t("common.current_note")
    identity = context.rootScope.identity
  } else {
    const summary = findNoteByTitle(target.noteTitle)
    if (!summary) return null
    title = summary.title
    identity = `note:${summary.id}`
    const local = useNotes.getState().contents[summary.id]
    if (local !== undefined) {
      content = local
    } else {
      content = await fetchEmbedContent(summary.id)
    }
  }

  const body = parseFrontMatter(content).body
  const resolvedScope = { content, title, identity }
  const signature = `${identity}#${target.heading ?? ''}#${target.blockId ?? ''}`
  if (target.blockId) {
    const block = extractBlock(body, target.blockId)
    return block == null ? null : {
      markdown: block,
      label: `${title} › ^${target.blockId}`,
      scope: resolvedScope,
      signature,
    }
  }
  if (target.heading) {
    const section = extractHeadingSection(body, target.heading)
    return section == null ? null : {
      markdown: section,
      label: `${title} › ${target.heading}`,
      scope: resolvedScope,
      signature,
    }
  }
  return { markdown: embeddableMarkdown(title, body), label: title, scope: resolvedScope, signature }
}

/**
 * A `.elixir` note holds a mind map body, not Markdown: embedded as it is, the reader
 * gets a wall of JSON. Wrapped in a ```mindmap fence it goes through the same drawer a
 * block does — and, like every other embed, comes out a still picture rather than a
 * writable map, because writing back would point at lines of a note that is not there.
 */
function embeddableMarkdown(title: string, body: string): string {
  return isMindmapDocumentTitle(title) && isMindmapDocumentBody(body) ? mindmapDocumentAsFence(body) : body
}

export function extractHeadingSection(markdown: string, heading: string): string | null {
  const lines = markdown.split(/\r?\n/)
  const wanted = normalize(stripInlineMarkdown(heading))
  let fence: { char: string; length: number } | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMarker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fenceMarker) {
      if (!fence) fence = { char: fenceMarker[0]!, length: fenceMarker.length }
      else if (fenceMarker[0] === fence.char && fenceMarker.length >= fence.length) fence = null
      continue
    }
    if (fence) continue
    const match = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*(?:\{[^{}]+\})?$/.exec(line)
    if (!match || normalize(stripInlineMarkdown(match[2]!)) !== wanted) continue
    const level = match[1]!.length
    let end = lines.length
    let innerFence: { char: string; length: number } | null = null
    for (let cursor = index + 1; cursor < lines.length; cursor++) {
      const candidate = lines[cursor]!
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(candidate)?.[1]
      if (marker) {
        if (!innerFence) innerFence = { char: marker[0]!, length: marker.length }
        else if (marker[0] === innerFence.char && marker.length >= innerFence.length) innerFence = null
        continue
      }
      if (innerFence) continue
      const next = /^[ \t]{0,3}(#{1,6})[ \t]+/.exec(candidate)
      if (next && next[1]!.length <= level) {
        end = cursor
        break
      }
    }
    return lines.slice(index, end).join('\n').trim()
  }
  return null
}

export function extractBlock(markdown: string, blockId: string): string | null {
  const safeId = blockId.replace(/[^A-Za-z0-9_-]/g, '')
  if (!safeId) return null
  const marker = new RegExp(`(?:^|\\s)\\^${escapeRegExp(safeId)}[ \\t]*$`)
  const lines = markdown.split(/\r?\n/)
  let fence: { char: string; length: number } | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMarker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fenceMarker) {
      if (!fence) fence = { char: fenceMarker[0]!, length: fenceMarker.length }
      else if (fenceMarker[0] === fence.char && fenceMarker.length >= fence.length) fence = null
      continue
    }
    if (fence || !marker.test(line)) continue

    const cleaned = line.replace(marker, '').trimEnd()
    if (/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(line)) return cleaned.trim()
    let start = index
    while (start > 0 && lines[start - 1]!.trim() && !/^ {0,3}#{1,6}\s/.test(lines[start - 1]!)) start--
    return [...lines.slice(start, index), cleaned].join('\n').trim()
  }
  return null
}

function showError(embed: HTMLElement, message: string): void {
  embed.classList.remove('loading', 'ready')
  embed.classList.add('error')
  const body = embed.querySelector<HTMLElement>('.note-embed-body')
  if (body) {
    body.textContent = message
    body.removeAttribute('aria-busy')
  }
}

function stripInlineMarkdown(value: string): string {
  return value
    .replace(/\{[^{}]+\}\s*$/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_whole, target: string, alias?: string) => alias || target)
    .replace(/[*_~`=+]/g, '')
    .trim()
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
