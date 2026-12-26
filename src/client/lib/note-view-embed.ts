/** Read-only rendered embeds for saved note property view fences. */
import type { NotePropertyTableRow, NoteViewConfig } from '@shared/types'
import { notesApi } from './api-notes'
import { t } from './i18n'
import { decodeDataValue } from './markdown/data-attr'
import { useUi } from '../store/ui'
import { useNotes } from '../store/notes'

export { propertyViewIdFromFence, viewEmbedHostMarkup } from './markdown/view-embed-host'

let pendingViewId = ''

export function takePendingPropertyView(): string {
  const id = pendingViewId
  pendingViewId = ''
  return id
}
export function showViewEmbedSource(root: ParentNode): void {
  for (const host of root.querySelectorAll<HTMLElement>('[data-note-view-id]')) {
    if (host.dataset.noteViewShown === 'source') continue
    const source = decodeDataValue(host.dataset.noteViewSource ?? '')
    host.classList.remove('loading')
    host.classList.add('is-source')
    host.setAttribute('aria-busy', 'false')
    host.replaceChildren(header(t('notes.view_embed_source')), sourceBlock(source))
    host.dataset.noteViewShown = 'source'
  }
}

function header(title: string, actions: HTMLElement[] = []): HTMLElement {
  const head = document.createElement('div')
  head.className = 'note-view-embed-head'
  const label = document.createElement('span')
  label.className = 'note-view-embed-title'
  label.textContent = title
  head.append(label)
  if (actions.length > 0) {
    const group = document.createElement('span')
    group.className = 'note-view-embed-actions'
    group.append(...actions)
    head.append(group)
  }
  return head
}

function sourceBlock(source: string): HTMLElement {
  const pre = document.createElement('pre')
  pre.className = 'dataview-source'
  pre.textContent = source
  return pre
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'note-view-embed-btn'
  button.textContent = label
  button.addEventListener('click', onClick)
  return button
}

function displayCell(value: unknown): string {
  if (Array.isArray(value)) return value.map((entry) => String(entry ?? '')).join(', ')
  return value === null || value === undefined ? '' : String(value)
}

function deriveColumns(rows: NotePropertyTableRow[]): string[] {
  const seen = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row.properties)) if (seen.size < 8) seen.add(key)
  }
  return [...seen]
}

function renderTable(host: HTMLElement, viewId: string, name: string, config: NoteViewConfig, rows: NotePropertyTableRow[], allowEdit: boolean): void {
  const columns = config.columns.length > 0 ? config.columns : deriveColumns(rows)
  const openEditor = () => {
    pendingViewId = viewId
    useUi.getState().openPanel('notes-table')
  }
  const actions = allowEdit
    ? [actionButton(t('notes.view_embed_edit'), openEditor)]
    : []
  const body = document.createElement('div')
  body.className = 'note-view-embed-body'
  if (rows.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'note-view-embed-empty'
    empty.textContent = t('notes.table_empty')
    body.append(empty)
  } else {
    const wrap = document.createElement('div')
    wrap.className = 'note-view-embed-scroll'
    const table = document.createElement('table')
    table.className = 'note-view-embed-table'
    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    for (const label of [t('notes.table_title_column'), ...columns]) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = label
      headRow.append(th)
    }
    thead.append(headRow)
    const tbody = document.createElement('tbody')
    for (const row of rows) {
      const tr = document.createElement('tr')
      const titleCell = document.createElement('td')
      const titleButton = actionButton(row.note.title || t('common.untitled_note'), () => {
        useNotes.getState().openNote(row.note.id)
      })
      titleButton.className = 'note-view-embed-link'
      titleCell.append(titleButton)
      tr.append(titleCell)
      for (const key of columns) {
        const td = document.createElement('td')
        td.textContent = displayCell(row.properties[key])
        tr.append(td)
      }
      tbody.append(tr)
    }
    table.append(thead, tbody)
    wrap.append(table)
    body.append(wrap)
  }
  host.classList.remove('loading')
  host.setAttribute('aria-busy', 'false')
  host.replaceChildren(header(name, actions), body)
}

export function mountViewEmbeds(root: Document | HTMLElement, options: { allowEdit: boolean }): void {
  for (const host of root.querySelectorAll<HTMLElement>('[data-note-view-id]')) {
    if (host.dataset.noteViewWired === '1' || host.dataset.noteViewShown === 'source') continue
    host.dataset.noteViewWired = '1'
    const viewId = host.dataset.noteViewId ?? ''
    void (async () => {
      try {
        const list = await notesApi.notes.views.list()
        const view = list.views.find((entry) => entry.id === viewId)
        if (!view) {
          host.classList.remove('loading')
          host.classList.add('is-error')
          host.setAttribute('aria-busy', 'false')
          host.replaceChildren(
            header(t('notes.view_embed_missing')),
            sourceBlock(decodeDataValue(host.dataset.noteViewSource ?? '')),
          )
          return
        }
        const page = await notesApi.notes.views.rows(viewId, { limit: 50 })
        renderTable(host, viewId, view.name, view.config, page.rows, options.allowEdit)
      } catch (error) {
        host.classList.remove('loading')
        host.classList.add('is-error')
        host.setAttribute('aria-busy', 'false')
        const body = document.createElement('div')
        body.className = 'note-view-embed-body'
        body.textContent = error instanceof Error ? error.message : String(error)
        host.replaceChildren(header(t('notes.view_embed_failed')), body)
      }
    })()
  }
}