import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, Eye, Link2, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import type { ShareListItem } from '@shared/types'
import { sharedNotesService } from './shared-notes-service'
import { fullTime } from '../../lib/time'
import { COPY_RESET_MS } from '../../lib/motion'
import { Button } from '../../components/primitives'
import { FilterInput } from '../../components/FilterInput'
import { confirm } from '../../components/overlay'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { useSettingsResource } from './resource'
import { sharesResource } from './resources'
import { SharePanel } from "@/features/share/SharePanel"
import { compileQuery, queryKeeps } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'

export function SharedNotes() {
  const [shares, setShares] = useSettingsResource(sharesResource)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<ShareListItem | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const copiedTimer = useRef(0)
  const revokeRef = useRef<string | null>(null)
  const toast = useUi((state) => state.toast)
  const openNote = useNotes((state) => state.openNote)
  const pull = useNotes((state) => state.pull)

  const load = useCallback(async (force = false) => {
    setRefreshing(true)
    setError(null)
    try {
      await sharesResource.load(force)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
    return () => {
      window.clearTimeout(copiedTimer.current)
    }
  }, [load])

  const filter = useMemo(() => compileQuery(query), [query])
  // `queryKeeps` reads a pinyin initial out of the dictionary, so a listing filtered by it has to
  // re-run when that dictionary lands; without this the list can freeze on the pre-dictionary answer.
  const pinyinVersion = usePinyinVersion()
  const visible = useMemo(() => {
    // One matcher for both fields: a row that answers the title by its initials and the address by
    // literal characters would look like a filter that works on one column and not the other.
    return shares?.filter((share) => queryKeeps(filter, share.noteTitle ?? '') || queryKeeps(filter, share.url)) ?? []
  }, [shares, filter, pinyinVersion])

  const copy = async (share: ShareListItem) => {
    try {
      await navigator.clipboard.writeText(share.url)
      setCopied(share.noteId)
      window.clearTimeout(copiedTimer.current)
      copiedTimer.current = window.setTimeout(() => setCopied(null), COPY_RESET_MS)
    } catch {
      toast({ title: t('preview.could_not_copy'), tone: 'danger' })
    }
  }

  const revoke = async (share: ShareListItem) => {
    if (revokeRef.current) return
    revokeRef.current = share.noteId
    setRevoking(share.noteId)
    try {
      const ok = await confirm({
        title: t('share.revoke_this_public_link'),
        description: t('share.anyone_who_gets_the_link_will_immediately_lose_access'),
        confirmLabel: t('share.revoke_link'),
        tone: 'danger',
      })
      if (!ok) return
      await sharedNotesService.revoke(share.noteId)
      setShares((current) => current?.filter((item) => item.noteId !== share.noteId) ?? null)
      toast({ title: t('share.link_revoked'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('common.action_failed'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    } finally {
      revokeRef.current = null
      setRevoking(null)
    }
  }

  const visitNote = async (share: ShareListItem) => {
    if (!useNotes.getState().notes[share.noteId]) {
      // The line below is this call's error path: a pull that fails leaves the note out of the index, and
      // the same check then says `source_note_unavailable` out loud. Swallowing here only avoids reporting
      // the missing note twice — once as a failed sync and once as the truth about the note.
      await pull({ force: true }).catch(() => {})
    }
    if (!useNotes.getState().notes[share.noteId]) {
      toast({ title: t('share.source_note_unavailable'), tone: 'danger' })
      return
    }
    useUi.getState().closePanel()
    try {
      await openNote(share.noteId)
    } catch (cause) {
      toast({ title: t('share.source_note_unavailable'), description: cause instanceof Error ? cause.message : String(cause), tone: 'danger' })
    }
  }

  return <section>
    <div className="mb-2 flex items-center justify-between gap-2">
      <div>
        <h3 data-setting-title={t('share.shared_notes')} className="text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">{t('share.shared_notes')}</h3>
        <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('share.shared_notes_description')}</p>
      </div>
      <Button size="sm" variant="ghost" icon={<RefreshCw size={13}/>} loading={refreshing} onClick={() => void load(true)} aria-label={t('share.refresh_list')} title={t('share.refresh_list')} />
    </div>

    {shares && shares.length > 0 && <FilterInput size="panel" className="mb-2" value={query} onChange={setQuery} query={filter} label={t('share.search_shared_notes')} placeholder={t('share.search_shared_notes')}/>}

    {error && <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
      <span>{t('share.could_not_load_list')}: {error}</span>
      <Button size="sm" variant="secondary" onClick={() => void load(true)}>{t('common.retry')}</Button>
    </div>}

    {shares === null ? (refreshing && <p role="status" className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('common.loading')}</p>) :
      shares?.length === 0 ? <p className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('share.no_shared_notes')}</p> :
      visible.length === 0 ? <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('share.no_matching_shares')}</p> :
      <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
        {visible.map((share) => {
          const expired = share.expiresAt !== null && share.expiresAt <= Date.now()
          const trashed = share.deletedAt !== null
          return <div key={share.noteId} className="px-3 py-3">
            <div className="flex items-start justify-between gap-2">
              <button type="button" disabled={trashed} onClick={() => void visitNote(share)} className="min-w-0 truncate text-left text-[length:var(--text-13)] font-medium text-[var(--text-primary)] hover:text-[var(--accent)] disabled:cursor-default disabled:hover:text-[var(--text-primary)]" title={share.noteTitle || t('common.untitled_note')}>{share.noteTitle || t('common.untitled_note')}</button>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[length:var(--text-10-5)] font-medium ${trashed || expired ? 'bg-[var(--bg-inset)] text-[var(--text-tertiary)]' : 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'}`}>
                {trashed ? t('share.in_trash') : expired ? t('share.expired') : t('share.active')}
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              <Link2 size={12} className="shrink-0" />
              <input readOnly value={share.url} aria-label={`${t('share.public_link')}: ${share.noteTitle || t('common.untitled_note')}`} onFocus={(event) => event.currentTarget.select()} className="min-w-0 flex-1 truncate rounded-[var(--r-sm)] bg-transparent text-[length:var(--text-11)] text-[var(--text-secondary)] transition-[box-shadow] duration-[var(--dur-fast)] focus:shadow-[var(--shadow-ring-focus)] focus:outline-none" />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              <span className="inline-flex items-center gap-1"><Eye size={11} />{share.views}{t('share.visits')}</span>
              {share.hasPassword && <span>{t('share.passcode_protected')}</span>}
              <span>{share.expiresAt ? t('share.expires_value0', { value0: fullTime(share.expiresAt) }) : t('share.never_expires_71ab34')}</span>
              <span title={fullTime(share.createdAt)}>{t('common.created')}{fullTime(share.createdAt)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="secondary" icon={copied === share.noteId ? <Check size={12} /> : <Copy size={12} />} onClick={() => void copy(share)}>{copied === share.noteId ? t('common.copied') : t('common.copy')}</Button>
              <a href={share.url} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><ExternalLink size={12} />{t('share.open_link')}</a>
              {!trashed && <Button size="sm" variant="ghost" icon={<Settings2 size={12} />} onClick={() => setSelected(share)}>{t('share.manage')}</Button>}
              <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} loading={revoking === share.noteId} disabled={revoking !== null} className="text-[var(--danger)]" onClick={() => void revoke(share)}>{t('share.revoke_link')}</Button>
            </div>
          </div>
        })}
      </div>}

    {selected && <SharePanel key={selected.noteId} targetNote={{ id: selected.noteId, title: selected.noteTitle }} onClose={() => setSelected(null)} onChanged={() => void load(true)} />}
  </section>
}
