import { INKNOTE_DEFAULT_NAMES } from '@shared/inknote/constants'
import type { InknoteNoteMeta } from '@shared/inknote/types'
import { t, type MessageKey } from '../../lib/i18n'

const DEFAULT_NAME_KEYS = {
  [INKNOTE_DEFAULT_NAMES.subject]: 'inknote.default_subject',
  [INKNOTE_DEFAULT_NAMES.notebook]: 'inknote.default_notebook',
  [INKNOTE_DEFAULT_NAMES.recoveredNotebook]: 'inknote.recovered_notebook',
  [INKNOTE_DEFAULT_NAMES.recording]: 'inknote.default_recording',
} as const satisfies Record<string, MessageKey>

export function inknoteDisplayName(name: string): string {
  const key = DEFAULT_NAME_KEYS[name as keyof typeof DEFAULT_NAME_KEYS]
  return key ? t(key) : name
}

export function inknoteNoteTitle(note: Pick<InknoteNoteMeta, 'title' | 'encrypted'>): string {
  return note.encrypted ? t('inknote.locked_title') : note.title || t('inknote.untitled')
}
