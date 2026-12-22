

import type { ScriptSnippetDetail } from '@shared/scriptshub/types'

import { defaultFileNames, languageFor, type ScriptLanguageId } from '@shared/scriptshub/languages'

import { t } from '../../lib/i18n'

import { confirm } from '../../components/overlay'

export interface DraftFile {
  key: string
  id?: string
  name: string
  language: ScriptLanguageId
  content: string
}

export interface Draft {
  title: string
  description: string
  folderId: string | null
  sourceUrl: string
  notes: string
  tags: string[]
  files: DraftFile[]
}

export interface StoredDraft {
  draft: Draft
  baseRev: number
  baseRowVersion: number
  savedAt: number
  stale?: boolean
}

export const DRAFT_KEY_PREFIX = 'scriptshub:draft:'

export function draftKey(id: string): string {
  return `${DRAFT_KEY_PREFIX}${id}`
}

export function readStoredDraft(detail: ScriptSnippetDetail): StoredDraft | null {
  try {
    const raw = window.sessionStorage.getItem(draftKey(detail.id))
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredDraft>
    if (!value.draft || typeof value.draft.title !== 'string' || !Array.isArray(value.draft.files)) {
      window.sessionStorage.removeItem(draftKey(detail.id))
      console.warn('[inkstone] scriptshub draft was invalid and has been removed')
      return null
    }
    if (value.baseRev !== detail.rev || value.baseRowVersion !== detail.rowVersion) {
      console.warn('[inkstone] scriptshub draft belonged to an older revision and has been kept for conflict review')
      return { ...(value as StoredDraft), stale: true }
    }
    return value as StoredDraft
  } catch (error) {
    console.warn('[inkstone] scriptshub draft could not be read:', error instanceof Error ? error.message : error)
    return null
  }
}

export function clearStoredDraft(id: string): void {
  try {
    window.sessionStorage.removeItem(draftKey(id))
  } catch (error) {
    console.warn('[inkstone] scriptshub draft could not be cleared:', error instanceof Error ? error.message : error)
  }
}

export async function confirmScriptsHubDraftDiscard(): Promise<boolean> {
  return confirm({
    title: t('scriptshub.editor.discard_title'),
    description: t('scriptshub.editor.discard_body'),
    confirmLabel: t('scriptshub.editor.discard_confirm'),
    tone: 'danger',
  })
}

export function draftFromDetail(detail: ScriptSnippetDetail): Draft {
  return {
    title: detail.title,
    description: detail.description,
    folderId: detail.folderId,
    sourceUrl: detail.sourceUrl,
    notes: detail.notes,
    tags: detail.tags.map((tag) => tag.id),
    files: detail.files.map((file) => ({
      key: file.id,
      id: file.id,
      name: file.name,
      language: file.language,
      content: file.content,
    })),
  }
}

export function localFileKey(): string {
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function fileNameFor(language: ScriptLanguageId, existing: readonly DraftFile[]): string {
  let name = defaultFileNames(language)[0]!
  if (!existing.some((file) => file.name.toLowerCase() === name.toLowerCase())) return name
  for (let index = 2; index < 100; index++) {
    const candidate = `part-${index}.${languageFor(language).defaultExtension}`
    if (!existing.some((file) => file.name.toLowerCase() === candidate.toLowerCase())) return candidate
  }
  return `${Date.now()}.${languageFor(language).defaultExtension}`
}

export function lineCount(text: string): number {
  return text ? text.split('\n').length : 1
}
