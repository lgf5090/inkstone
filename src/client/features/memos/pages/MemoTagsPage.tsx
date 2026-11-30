import { useMemo, useState, type ReactElement } from 'react'
import { FolderInput, Hash, Pencil, Trash2, Unlink } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { memosApi } from '../api'
import { memoErrorMessage } from '../errors'
import { bump, useRevision } from '../events'
import { useMemoResource } from '../use-resource'

interface TagEditor {
  tag: string
  mode: 'rename' | 'move'
}

export function MemoTagsPage(): ReactElement {
  const revision = useRevision('stats')
  const stats = useMemoResource((signal) => memosApi.stats.get({ includeDays: false }, signal), [revision])
  const [editor, setEditor] = useState<TagEditor | null>(null)
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tags = useMemo(
    () => Object.entries(stats.data?.tagCounts ?? {}).sort(([left], [right]) => left.localeCompare(right)),
    [stats.data],
  )

  const rewrite = async (tag: string, action: 'rename' | 'detach' | 'delete', to?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await memosApi.tags.rewrite({ from: tag, action, ...(to ? { to } : {}) })
      for (const domain of ['stats', 'list', 'detail'] as const) bump(domain)
      useUi.getState().toast({
        title: t('memos.tags.rewrite_done', { count: result.updated + result.deleted }),
        description: result.encryptedSkipped > 0
          ? t('memos.tags.encrypted_skipped', { count: result.encryptedSkipped })
          : undefined,
        tone: 'success',
      })
      setEditor(null)
      stats.reload()
    } catch (cause) {
      setError(memoErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const detach = async (tag: string): Promise<void> => {
    if (!await confirm({
      title: t('memos.tags.detach_title', { tag }),
      description: t('memos.tags.detach_description'),
      confirmLabel: t('memos.tags.detach'),
    })) return
    await rewrite(tag, 'detach')
  }

  const deleteTag = async (tag: string): Promise<void> => {
    if (!await confirm({
      title: t('memos.tags.delete_title', { tag }),
      description: t('memos.tags.delete_description'),
      confirmLabel: t('memos.tags.delete'),
      tone: 'danger',
    })) return
    await rewrite(tag, 'delete')
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-memos-tags="">
      <div className="mx-auto w-full max-w-[var(--memo-page-width)] px-3 py-3 md:px-5 md:py-4">
        <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('memos.nav.manage_tags')}</h2>
        <p className="mt-0.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {t('memos.tags.manage_description')}
        </p>
        {stats.status === 'loading' && !stats.data ? <LoadingBlock label={t('memos.common.loading')} /> : null}
        {stats.status === 'error' && !stats.data ? (
          <Empty
            art="notes"
            title={t('memos.tags.error')}
            description={stats.error ?? t('memos.feed.error_description')}
            action={<Button size="sm" onClick={stats.reload}>{t('memos.common.retry')}</Button>}
          />
        ) : null}
        {stats.status === 'ready' && tags.length === 0 ? (
          <Empty art="archive" title={t('memos.tags.empty')} description={t('memos.tags.manage_empty')} />
        ) : null}
        {tags.length > 0 ? (
          <ul className="mt-3 divide-y divide-[var(--border-subtle)] rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            {tags.map(([tag, count]) => (
              <li key={tag} className="flex flex-wrap items-center gap-2 p-2.5">
                <Hash size={13} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]" />
                <span className="min-w-0 flex-1 break-all text-[length:var(--text-12-5)] text-[var(--text-primary)]">{tag}</span>
                <span className="text-[length:var(--text-11)] tabular text-[var(--text-tertiary)]">{count}</span>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" icon={<Pencil size={13} />} aria-label={t('memos.tags.rename_action', { tag })} onClick={() => { setEditor({ tag, mode: 'rename' }); setTarget(tag) }}>
                    {t('memos.tags.rename')}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<FolderInput size={13} />} aria-label={t('memos.tags.move_action', { tag })} onClick={() => { setEditor({ tag, mode: 'move' }); setTarget('') }}>
                    {t('memos.tags.move')}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Unlink size={13} />} aria-label={t('memos.tags.detach_action', { tag })} onClick={() => void detach(tag)}>
                    {t('memos.tags.detach')}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} aria-label={t('memos.tags.delete_action', { tag })} onClick={() => void deleteTag(tag)}>
                    {t('memos.tags.delete')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <p role="alert" className="mt-2 text-[length:var(--text-11-5)] text-[var(--danger)]">{error}</p> : null}
      </div>
      <Modal
        open={editor !== null}
        onClose={() => setEditor(null)}
        title={t(editor?.mode === 'move' ? 'memos.tags.move_title' : 'memos.tags.rename_title')}
        description={t(editor?.mode === 'move' ? 'memos.tags.move_description' : 'memos.tags.rename_description')}
        width={460}
        footer={(
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="secondary" onClick={() => setEditor(null)}>{t('common.cancel')}</Button>
            <Button size="sm" variant="primary" loading={busy} disabled={!target.trim()} onClick={() => void rewrite(editor!.tag, 'rename', target.trim())}>
              {t(editor?.mode === 'move' ? 'memos.tags.move' : 'memos.tags.rename')}
            </Button>
          </div>
        )}
      >
        <Field label={t('memos.tags.target')} hint={t('memos.tags.target_hint')}>
          <Input value={target} onChange={(event) => setTarget(event.target.value)} autoFocus />
        </Field>
      </Modal>
    </div>
  )
}
