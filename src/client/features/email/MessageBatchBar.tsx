import { useRef, useState } from 'react'
import { Archive, Clock, FolderInput, Mail, MailOpen, RotateCcw, ShieldBan, ShieldCheck, Star, Tag, Trash2, X } from 'lucide-react'
import type { EmailBatchAction, EmailFolder, EmailTag } from '@shared/email/model'
import { EMAIL_TRASH_RETENTION_DAYS } from '@shared/email/model'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Menu, confirm, useEscape, type MenuItem } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { folderPathLabel, snoozeMenuItems } from './MessageRow'

export function MessageBatchBar({
  selectedCount,
  allImportant,
  folderId,
  folders,
  tags,
  onClear,
  onAction,
  onTag,
  onSnooze,
  onImportant,
  trashRetentionDays = EMAIL_TRASH_RETENTION_DAYS,
}: {
  selectedCount: number
  allImportant: boolean
  /** The folder the list shows, so the bar offers restore in the trash and hides moves that cannot apply. */
  folderId: string | null
  folders: readonly EmailFolder[]
  tags: readonly EmailTag[]
  onClear: () => void
  onAction: (action: EmailBatchAction, folderId?: string) => Promise<boolean>
  onTag: (tagId: string) => Promise<boolean>
  onSnooze: (until: string) => Promise<boolean>
  onImportant: (important: boolean) => Promise<boolean>
  trashRetentionDays?: number
}) {
  const [moveOpen, setMoveOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const [snoozeOpen, setSnoozeOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const moveRef = useRef<HTMLButtonElement>(null)
  const tagRef = useRef<HTMLButtonElement>(null)
  const snoozeRef = useRef<HTMLButtonElement>(null)
  useEscape(selectedCount > 0, onClear)
  if (selectedCount === 0) return null

  const inTrash = folderId === 'trash'
  const inSpam = folderId === 'spam'

  const run = async (action: EmailBatchAction, targetFolderId?: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await onAction(action, targetFolderId)
    } finally {
      setBusy(false)
    }
  }

  const runOther = async (task: () => Promise<boolean>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await task()
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (busy) return
    const ok = await confirm({
      title: t('email.batch.delete_title'),
      description: t('email.batch.delete_hint', { days: trashRetentionDays }),
      confirmLabel: t('email.detail.delete'),
      tone: 'danger',
    })
    if (ok) await run('trash')
  }

  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const moveItems: MenuItem[] = folders.some((folder) => folder.id !== 'trash')
    ? folders
        .filter((folder) => folder.id !== 'trash')
        .map((folder) => ({
          id: folder.id,
          label: folderPathLabel(folder, byId),
          icon: <FolderInput size={13} />,
          onSelect: () => {
            setMoveOpen(false)
            void run('move', folder.id)
          },
        }))
    : [{ id: 'empty', label: t('email.message.move_empty'), disabled: true }]
  const tagItems: MenuItem[] = tags.length > 0
    ? tags.map((tag) => ({
        id: tag.id,
        label: tag.name,
        icon: <Tag size={13} />,
        onSelect: () => {
          setTagOpen(false)
          void runOther(() => onTag(tag.id))
        },
      }))
    : [{ id: 'empty', label: t('email.list.batch_tags_empty'), disabled: true }]

  return (
    <div
      role="toolbar"
      aria-label={t('email.batch.bar')}
      aria-busy={busy}
      data-email-batch-bar=""
      className="anim-pop absolute bottom-[var(--sp-4)] left-1/2 z-[var(--z-float)] flex max-w-[calc(100%_-_var(--sp-8))] -translate-x-1/2 flex-wrap items-center justify-center gap-[var(--sp-2)] rounded-[var(--r-xl)] border border-[var(--border-default)] bg-[var(--bg-overlay)] px-[var(--sp-4)] py-[var(--sp-2)] shadow-[var(--shadow-modal)]"
    >
      <div className="flex items-center gap-[var(--sp-2)] border-r border-[var(--border-subtle)] pr-[var(--sp-3)]">
        <span aria-live="polite" className="text-[length:var(--text-12-5)] font-semibold tabular-nums text-[var(--text-primary)]">
          {t('email.batch.selected', { count: selectedCount })}
        </span>
        {busy && <Spinner size={12} />}
        {busy && <span className="sr-only">{t('email.batch.working')}</span>}
        <IconButton label={t('email.batch.clear')} size="sm" disabled={busy} onClick={onClear}>
          <X size={13} />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-[var(--sp-1-5)]">
        <Button size="sm" variant="secondary" icon={<MailOpen size={13} />} disabled={busy} onClick={() => { void run('read') }}>
          {t('email.list.mark_read')}
        </Button>
        <Button size="sm" variant="secondary" icon={<Mail size={13} />} disabled={busy} onClick={() => { void run('unread') }}>
          {t('email.list.mark_unread')}
        </Button>
        <Button size="sm" variant="secondary" icon={<Star size={13} />} disabled={busy} onClick={() => { void run('star') }}>
          {t('email.list.star')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={<Star size={13} fill={allImportant ? 'currentColor' : 'none'} />}
          disabled={busy}
          onClick={() => { void runOther(() => onImportant(!allImportant)) }}
        >
          {t(allImportant ? 'email.list.unmark_important' : 'email.list.mark_important')}
        </Button>
        <Button
          ref={tagRef}
          size="sm"
          variant="secondary"
          icon={<Tag size={13} />}
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={tagOpen}
          onClick={() => setTagOpen((open) => !open)}
        >
          {t('email.list.batch_tag')}
        </Button>
        <Button
          ref={snoozeRef}
          size="sm"
          variant="secondary"
          icon={<Clock size={13} />}
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={snoozeOpen}
          onClick={() => setSnoozeOpen((open) => !open)}
        >
          {t('email.snooze.menu')}
        </Button>
        {inTrash ? (
          <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} disabled={busy} onClick={() => { void run('restore') }}>
            {t('common.restore')}
          </Button>
        ) : (
          <>
            <Button
              ref={moveRef}
              size="sm"
              variant="secondary"
              icon={<FolderInput size={13} />}
              disabled={busy}
              aria-haspopup="menu"
              aria-expanded={moveOpen}
              onClick={() => setMoveOpen((open) => !open)}
            >
              {t('email.message.move_to')}
            </Button>
            {folderId !== 'archive' && (
              <Button size="sm" variant="secondary" icon={<Archive size={13} />} disabled={busy} onClick={() => { void run('archive') }}>
                {t('email.message.archive')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              icon={inSpam ? <ShieldCheck size={13} /> : <ShieldBan size={13} />}
              disabled={busy}
              onClick={() => { void run(inSpam ? 'notspam' : 'spam') }}
            >
              {inSpam ? t('email.spam.not_spam') : t('email.spam.report')}
            </Button>
          </>
        )}
        {!inTrash && (
          <Button size="sm" variant="danger" icon={<Trash2 size={13} />} disabled={busy} onClick={() => { void remove() }}>
            {t('email.detail.delete')}
          </Button>
        )}
      </div>
      <Menu
        anchor={moveRef}
        open={moveOpen}
        onClose={() => setMoveOpen(false)}
        items={moveItems}
        align="end"
        width={200}
        label={t('email.message.move_to')}
      />
      <Menu
        anchor={tagRef}
        open={tagOpen}
        onClose={() => setTagOpen(false)}
        items={tagItems}
        align="end"
        width={200}
        label={t('email.list.batch_tag')}
      />
      <Menu
        anchor={snoozeRef}
        open={snoozeOpen}
        onClose={() => setSnoozeOpen(false)}
        items={snoozeMenuItems((until) => {
          setSnoozeOpen(false)
          void runOther(() => onSnooze(until))
        })}
        align="end"
        width={200}
        label={t('email.snooze.menu')}
      />
    </div>
  )
}
