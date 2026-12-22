import type { RefObject } from 'react'
import { ArrowLeft, Copy, MoreHorizontal, Pin, Save, Star } from 'lucide-react'
import type { ScriptLanguageId } from '@shared/scriptshub/languages'
import type { ScriptSnippetDetail } from '@shared/scriptshub/types'
import { t } from '../../lib/i18n'
import { relativeTime } from '../../lib/time'
import { Button, IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { Menu, type MenuItem } from '../../components/overlay'
import { LanguageIcon } from './language-icon'

export function SnippetEditorHeader({ detail, title, language, fileCount, saving, trashed, dirty, conflict, mobile, onBack, onTitleChange, onPatch, onCopy, onSave, moreAnchor, moreOpen, onMoreOpenChange, menuItems }: {
  detail: ScriptSnippetDetail
  title: string
  language: ScriptLanguageId
  fileCount: number
  saving: boolean
  trashed: boolean
  dirty: boolean
  conflict: boolean
  mobile: boolean
  onBack: () => void
  onTitleChange: (title: string) => void
  onPatch: (input: { isFavorite?: boolean; isPinned?: boolean }) => void
  onCopy: () => void
  onSave: () => void
  moreAnchor: RefObject<HTMLButtonElement | null>
  moreOpen: boolean
  onMoreOpenChange: (open: boolean) => void
  menuItems: MenuItem[]
}) {
  return (
    <header className="flex items-start gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5 md:px-4">
      {mobile && (
        <IconButton label={t('scriptshub.common.back')} onClick={onBack} className="mt-0.5">
          <ArrowLeft size={16} aria-hidden="true" />
        </IconButton>
      )}
      <LanguageIcon id={language} size={22} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <Input
          value={title}
          disabled={saving || trashed}
          aria-label={t('scriptshub.editor.title')}
          onChange={(event) => onTitleChange(event.target.value)}
          className="h-8 border-transparent bg-transparent px-1 text-[length:var(--text-16)] font-semibold md:h-8"
        />
        <div className="flex flex-wrap items-center gap-1.5 px-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
          <span>{t('scriptshub.editor.updated', { time: relativeTime(detail.updatedAt) })}</span>
          <span>·</span>
          <span>{t('scriptshub.editor.files_meta', { count: fileCount, revisions: detail.revisionCount })}</span>
          <span>·</span>
          <span>{t('scriptshub.editor.usage', { copies: detail.copyCount, downloads: detail.downloadCount })}</span>
          {dirty && <span className="text-[var(--warning)]">{t('scriptshub.editor.unsaved')}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {!mobile && (
          <>
            <IconButton
              label={detail.isFavorite ? t('scriptshub.editor.unfavorite') : t('scriptshub.editor.favorite')}
              active={detail.isFavorite}
              onClick={() => onPatch({ isFavorite: !detail.isFavorite })}
            >
              <Star size={15} aria-hidden="true" />
            </IconButton>
            <IconButton
              label={detail.isPinned ? t('scriptshub.editor.unpin') : t('scriptshub.editor.pin')}
              active={detail.isPinned}
              onClick={() => onPatch({ isPinned: !detail.isPinned })}
            >
              <Pin size={15} aria-hidden="true" />
            </IconButton>
            <IconButton label={t('scriptshub.editor.copy')} onClick={onCopy}>
              <Copy size={15} aria-hidden="true" />
            </IconButton>
          </>
        )}
        <Button variant="primary" size="sm" loading={saving} disabled={!dirty || trashed || conflict} icon={<Save size={12} aria-hidden="true" />} onClick={onSave}>
          {t('scriptshub.common.save')}
        </Button>
        <IconButton ref={moreAnchor} label={t('scriptshub.common.more')} onClick={() => onMoreOpenChange(true)}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </IconButton>
      </div>
      <Menu anchor={moreAnchor} open={moreOpen} onClose={() => onMoreOpenChange(false)} items={menuItems} align="end" width={210} />
    </header>
  )
}