/**
 * Executes a `button` fence's whitelisted actions. The renderer never runs arbitrary scripts:
 * every action here calls an existing typed app service, and read-only surfaces only allow
 * navigation to a note the public host can resolve.
 */
import { setFrontMatterValue, type FrontMatterValue } from '@shared/markdown-utils'
import type { NoteButtonAction, NoteButtonSpec } from '@shared/note-button'
import type { NoteTemplate } from '@shared/types'
import { parseWikiTarget } from '../../lib/markdown/renderer'
import { t } from '../../lib/i18n'
import { useNotes } from '../../store/notes'
import { findNoteByTitle } from '../../store/notes-selectors'
import { useNoteTemplates } from '../../store/note-templates'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'

export interface NoteButtonContext {
  noteId: string | null
  content: string
  readOnly: boolean
  openNote: (id: string) => Promise<unknown> | unknown
  editContent: (id: string, content: string) => void
  onWikiLink?: (target: ReturnType<typeof parseWikiTarget>) => boolean
}

export function canRunButtonInReadOnly(spec: NoteButtonSpec): boolean {
  return spec.actions.every((action) => action.type === 'openNote')
}

async function resolveTemplate(templateId: string): Promise<NoteTemplate | null> {
  const store = useNoteTemplates.getState()
  if (!store.hydrated) {
    await store.hydrate(useSession.getState().user?.id ?? '')
  }
  return useNoteTemplates.getState().templates.find(
    (template) => template.id === templateId || template.name === templateId,
  ) ?? null
}

function latestContent(ctx: NoteButtonContext): string | null {
  if (!ctx.noteId) return null
  return useNotes.getState().contents[ctx.noteId] ?? ctx.content
}

async function runAction(action: NoteButtonAction, ctx: NoteButtonContext): Promise<void> {
  switch (action.type) {
    case 'appendTemplate': {
      if (ctx.readOnly || !ctx.noteId) return
      const template = await resolveTemplate(action.templateId)
      if (!template) {
        useUi.getState().toast({ title: t('preview.button_template_missing'), tone: 'warning' })
        return
      }
      const { renderTemplateBodyText } = await import('@/features/templater/run-shell')
      const current = useNotes.getState().notes[ctx.noteId]
      const base = latestContent(ctx)
      if (base === null) return
      const note = current ? { ...current, content: base } : null
      const rendered = await renderTemplateBodyText(template, note, current?.title ?? '')
      if (!rendered) {
        useUi.getState().toast({ title: t('preview.button_action_failed'), tone: 'danger' })
        return
      }
      const separator = base.length === 0 || base.endsWith('\n\n')
        ? ''
        : base.endsWith('\n')
          ? '\n'
          : '\n\n'
      ctx.editContent(ctx.noteId, `${base}${separator}${rendered.text}`)
      useUi.getState().toast({ title: t('preview.button_action_done'), tone: 'success' })
      return
    }
    case 'createFromTemplate': {
      if (ctx.readOnly) return
      const template = await resolveTemplate(action.templateId)
      if (!template) {
        useUi.getState().toast({ title: t('preview.button_template_missing'), tone: 'warning' })
        return
      }
      const { createNoteFromTemplate } = await import('../../lib/template-notes')
      const id = await createNoteFromTemplate(template, {
        ...(action.title ? { title: action.title } : {}),
        ...(action.folderId ? { folderId: action.folderId } : {}),
      })
      if (!id) {
        useUi.getState().toast({ title: t('preview.button_action_failed'), tone: 'danger' })
        return
      }
      return
    }
    case 'setProperty': {
      if (ctx.readOnly || !ctx.noteId) return
      const base = latestContent(ctx)
      if (base === null) return
      const next = setFrontMatterValue(base, action.key, action.value as FrontMatterValue)
      ctx.editContent(ctx.noteId, next)
      useUi.getState().toast({ title: t('preview.button_action_done'), tone: 'success' })
      return
    }
    case 'openNote': {
      if (ctx.readOnly && ctx.onWikiLink && action.title) {
        if (ctx.onWikiLink(parseWikiTarget(action.title))) return
      }
      const state = useNotes.getState()
      const note = action.noteId
        ? state.notes[action.noteId]
        : action.title
          ? findNoteByTitle(action.title)
          : undefined
      if (!note || note.deletedAt) {
        if (!ctx.readOnly) {
          useUi.getState().toast({ title: t('preview.button_note_missing'), tone: 'warning' })
        }
        return
      }
      await ctx.openNote(note.id)
      return
    }
  }
}

export async function runNoteButtonSpec(spec: NoteButtonSpec, ctx: NoteButtonContext): Promise<void> {
  if (ctx.readOnly && !canRunButtonInReadOnly(spec)) return
  for (const action of spec.actions) {
    await runAction(action, ctx)
  }
}