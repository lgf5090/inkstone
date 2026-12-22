import { type ReactNode } from 'react'

import { SCRIPT_LANGUAGES, type ScriptLanguageId } from '@shared/scriptshub/languages'

import { t } from '../../lib/i18n'

import { Button, Spinner } from '../../components/primitives'
import { Input, commitOnEnter } from '../../components/form'
import { Empty } from '../../components/feedback'
import { Modal } from '../../components/overlay'
import { SelectMenu } from '../../components/select-menu'

import { LanguageIcon } from './language-icon'

export type FileDialogState = {
  mode: 'add' | 'rename'
  key?: string
  name: string
  language: ScriptLanguageId
  /** Set once the reader picks a language by hand, which then outranks the file-name extension. */
  languageTouched?: boolean
}

export function FileDialog({ state, onChange, onClose, onSubmit }: {
  state: FileDialogState | null
  onChange: (state: FileDialogState | null) => void
  onClose: () => void
  onSubmit: () => void
}) {
  return (
    <Modal
      open={state !== null}
      onClose={onClose}
      title={state?.mode === 'add' ? t('scriptshub.editor.add_file') : t('scriptshub.editor.rename_file')}
      width={420}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('scriptshub.common.cancel')}</Button>
          <Button variant="primary" disabled={!state?.name.trim()} onClick={onSubmit}>{t('scriptshub.common.save')}</Button>
        </>
      )}
    >
      {state && (
        <div className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.file_name')}</span>
            <Input
              autoFocus
              value={state.name}
              onChange={(event) => onChange({ ...state, name: event.target.value })}
              onKeyDown={(event) => commitOnEnter(event, onSubmit)}
              placeholder={t('scriptshub.editor.file_name_placeholder')}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.editor.file_language')}</span>
            <SelectMenu
              label={t('scriptshub.editor.file_language')}
              value={state.language}
              options={SCRIPT_LANGUAGES.map((language) => ({
                value: language.id,
                label: t(language.labelKey),
                icon: <LanguageIcon id={language.icon} size={13} />,
              }))}
              onChange={(language) => onChange({ ...state, language, languageTouched: true })}
              width={220}
            />
          </label>
        </div>
      )}
    </Modal>
  )
}

export function EditorPlaceholder({ art, title, description, action }: {
  art?: 'folder' | 'search' | 'notes'
  title: string
  description?: string
  action?: ReactNode
}) {
  return <Empty art={art} title={title} description={description} action={action} />
}

export function EditorLoading() {
  return <div className="flex h-full items-center justify-center"><Spinner size={20} /></div>
}

export function EditorError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-[length:var(--text-12-5)] text-[var(--danger)]">{message}</p>
      <Button size="sm" variant="secondary" onClick={onRetry}>{t('scriptshub.common.retry')}</Button>
    </div>
  )
}
