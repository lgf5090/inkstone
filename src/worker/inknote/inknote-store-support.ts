/** Shared row mappers, types and helpers for the inknote store. */
import { PAPER_STYLES } from '@shared/inknote/constants'
import { normalizePaperColor } from '@shared/inknote/color'
import type { InknotePageContent, InknoteNoteMeta, InknoteNotebook, InknotePage, InknotePaper, InknoteSubject, InknoteTemplate } from '@shared/inknote/types'
import { newId } from '../lib/id'
export type Row = Record<string, unknown>

export function text(row: Row, key: string): string {
  return typeof row[key] === 'string' ? row[key] as string : ''
}

export function number(row: Row, key: string): number {
  return typeof row[key] === 'number' ? row[key] as number : Number(row[key] ?? 0)
}

export function nullableText(row: Row, key: string): string | null {
  return typeof row[key] === 'string' ? row[key] as string : null
}

export function paperFromRow(row: Row): InknotePaper {
  const style = text(row, 'paper_style')
  const allowed = ['blank', 'line', 'grid', 'dot', 'cornell', 'check', 'planner', 'story', 'music', 'legal']
  return {
    style: (allowed.includes(style) ? style : 'line') as InknotePaper['style'],
    color: text(row, 'paper_color') || 'white',
    spacing: text(row, 'paper_spacing') === 'tight' ? 'tight' : text(row, 'paper_spacing') === 'wide' ? 'wide' : 'normal',
  }
}

export function toNoteMeta(row: Row): InknoteNoteMeta {
  const coverAssetId = nullableText(row, 'cover_asset_id')
  return {
    id: text(row, 'id'),
    notebookId: text(row, 'notebook_id'),
    title: text(row, 'title'),
    pageCount: number(row, 'page_count'),
    contentBytes: number(row, 'content_bytes'),
    pageWidth: number(row, 'page_width'),
    pageHeight: number(row, 'page_height'),
    contentWidth: number(row, 'content_width'),
    contentHeight: number(row, 'content_height'),
    paper: paperFromRow(row),
    colorTag: nullableText(row, 'color_tag'),
    pinned: number(row, 'pinned') === 1,
    coverAssetId,
    coverUrl: coverAssetId ? `/api/inknote/assets/${coverAssetId}?v=${number(row, 'updated_at')}` : null,
    encrypted: number(row, 'encrypted') === 1,
    rev: number(row, 'rev'),
    createdAt: number(row, 'created_at'),
    updatedAt: number(row, 'updated_at'),
    deletedAt: typeof row.deleted_at === 'number' ? row.deleted_at : null,
  }
}

export function toSubject(row: Row): InknoteSubject {
  return { id: text(row, 'id'), name: text(row, 'name'), position: number(row, 'position') }
}

export function toNotebook(row: Row): InknoteNotebook {
  return {
    id: text(row, 'id'),
    subjectId: text(row, 'subject_id'),
    name: text(row, 'name'),
    coverColor: text(row, 'cover_color'),
    emoji: text(row, 'emoji'),
    position: number(row, 'position'),
  }
}

export function toTemplate(row: Row): InknoteTemplate {
  let texts: InknoteTemplate['texts'] = []
  try {
    const parsed = JSON.parse(text(row, 'texts'))
    if (Array.isArray(parsed)) texts = parsed
  } catch {
    texts = []
  }
  const bgAssetId = nullableText(row, 'bg_asset_id')
  return {
    id: text(row, 'id'),
    name: text(row, 'name'),
    paper: paperFromRow(row),
    bgAssetId,
    bgUrl: bgAssetId ? `/api/inknote/assets/${bgAssetId}` : null,
    texts,
    title: text(row, 'title'),
    sub: text(row, 'sub'),
    titleSize: number(row, 'title_size'),
    subSize: number(row, 'sub_size'),
    builtIn: false,
    createdAt: number(row, 'created_at'),
  }
}

export const INKNOTE_PAGE_SIZE_LIMITS = { minWidth: 200, maxWidth: 4000, minHeight: 200, maxHeight: 4000 } as const

export type InknotePageDto = InknotePage & { contentError?: 'invalid_json' | 'invalid_shape' | 'too_large' }

export const NOTE_COLUMNS = 'id, notebook_id, title, paper_style, paper_color, paper_spacing, page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, encrypted, rev, created_at, updated_at, deleted_at'

export function sanitizePaperInput(raw: unknown): InknotePaper {
  const row = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Row : {}
  const styleRaw = typeof row.style === 'string' ? row.style : 'line'
  const style = PAPER_STYLES.some((entry) => entry.id === styleRaw) ? styleRaw as InknotePaper['style'] : 'line'
  const color = normalizePaperColor(row.color) ?? 'white'
  const spacingRaw = typeof row.spacing === 'string' ? row.spacing : 'normal'
  const spacing = spacingRaw === 'tight' || spacingRaw === 'wide' ? spacingRaw : 'normal'
  return { style, color, spacing }
}

export function defaultTitle(now: number): string {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function clonePageContent(content: InknotePageContent): InknotePageContent {
  return {
    format: content.format,
    version: content.version,
    strokes: content.strokes.map((stroke) => ({ ...stroke, id: newId(), points: stroke.points.map((point) => ({ ...point })) })),
    texts: content.texts.map((text) => ({ ...text, id: newId() })),
    images: content.images.map((image) => ({ ...image, id: newId() })),
    bg: content.bg ? { ...content.bg } : null,
    ...(content.layers?.length ? { layers: content.layers.map((layer) => ({ ...layer })) } : {}),
  }
}
