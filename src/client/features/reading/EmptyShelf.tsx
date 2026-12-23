/**
 * The first-run shelf.
 *
 * It names the two formats that actually work rather than every format the reference product reads,
 * because a reader who drops a MOBI in here gets a rejection with a reason, and would have been better
 * served by being told up front.
 */
import { BookOpen, Globe, Inbox, Plus } from 'lucide-react'
import { Button } from '../../components/primitives'
import { t } from '../../lib/i18n'

export function EmptyShelf({ busy, onPick, onSample, onGutenberg }: { busy: boolean; onPick: () => void; onSample: () => void; onGutenberg: () => void }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-14 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--text-tertiary)]">
        <Inbox size={24} />
      </span>
      <p className="font-serif text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('reading.shelf_empty_title')}</p>
      <p className="text-[length:var(--text-13)] leading-relaxed text-[var(--text-tertiary)]">{t('reading.shelf_empty_body')}</p>
      <Button variant="primary" size="md" icon={<Plus size={14} />} loading={busy} onClick={onPick}>
        {t('reading.add_books')}
      </Button>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button variant="secondary" size="sm" icon={<BookOpen size={13} />} onClick={onSample}>
          {t('reading.load_sample')}
        </Button>
        <Button variant="ghost" size="sm" icon={<Globe size={13} />} onClick={onGutenberg}>
          {t('reading.import_gutenberg')}
        </Button>
      </div>
      <p className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('reading.shelf_formats_hint')}</p>
    </div>
  )
}