/** Pure host-markup helpers for `view <id>` fences, safe to import from the renderer. */
import { escapeAttr, encodeDataValue, escapeHtml } from './data-attr'
import { t } from '../i18n'

const VIEW_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
let pendingViewId = ''

export function takePendingPropertyView(): string {
  const id = pendingViewId
  pendingViewId = ''
  return id
}

export function propertyViewIdFromFence(info: string, body: string): string | null {
  const parts = info.trim().split(/\s+/)
  const candidate = parts[0]?.toLocaleLowerCase() === 'view' ? parts[1] : undefined
  const raw = candidate ?? body.trim().split(/\s+/)[0]
  return raw && VIEW_ID_PATTERN.test(raw) ? raw : null
}

export function viewEmbedHostMarkup(line: string, info: string, body: string): string {
  const id = propertyViewIdFromFence(info, body)
  const source = [info.trim(), body.trim()].filter(Boolean).join('\n')
  if (!id) {
    return [
      `<div class="note-view-embed is-error"${line} data-note-view-invalid="true" aria-busy="false">`,
      `<div class="note-view-embed-head"><span class="note-view-embed-title">${escapeHtml(t('notes.view_embed_invalid'))}</span></div>`,
      `<pre class="dataview-source">${escapeHtml(source)}</pre>`,
      `</div>`,
    ].join('')
  }
  return [
    `<div class="note-view-embed loading"${line} data-note-view-id="${escapeAttr(id)}" data-note-view-source="${escapeAttr(encodeDataValue(source))}" aria-busy="true">`,
    `<div class="note-view-embed-head"><span class="note-view-embed-title">${escapeHtml(t('notes.view_embed_loading'))}</span></div>`,
    `<div class="note-view-embed-body">${escapeHtml(t('notes.view_embed_loading'))}</div>`,
    `</div>`,
  ].join('')
}

