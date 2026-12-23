/**
 * The all-publications screen: every distribution across snippets in one list.
 *
 * Each row shows where the file is served, its visibility and live state, and the one action a
 * reader most often needs — copy the URL, pause/resume, open the page, or unpublish. Tokens are
 * only available from this session's memory; a token-gated row without one says so instead of
 * silently copying an address that cannot be downloaded.
 */
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Copy, ExternalLink, Link2, Radio, Search, Trash2, X } from 'lucide-react'
import { publicationDetailPath, publicationUrlPath } from '@shared/scriptshub/path'
import type { ScriptPublication } from '@shared/scriptshub/types'
import { t } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { formatNumber } from '../../lib/time'
import { Badge, Button, IconButton, Spinner } from '../../components/primitives'
import { Input, Switch } from '../../components/form'
import { confirm } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { scriptshubApi } from './api'
import { useScriptsHub } from './store'
import { publicationLive, publicationUrl, tokenCopyBlocked } from './snippet-list-support'

const PAGE_SIZE = 20

export function PublicationsPage({ onBack }: { onBack: () => void }) {
  const toast = useUi((state) => state.toast)
  const publicationTokens = useScriptsHub((state) => state.publicationTokens)
  const [items, setItems] = useState<ScriptPublication[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return items
    return items.filter((entry) =>
      entry.path.toLowerCase().includes(needle)
      || entry.snippetTitle.toLowerCase().includes(needle)
      || (entry.fileName ?? '').toLowerCase().includes(needle),
    )
  }, [items, search])
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    void scriptshubApi.publications().then((response) => {
      if (alive) setItems(response.publications)
    }).catch((loadError: unknown) => {
      if (alive) setError(loadError instanceof Error ? loadError.message : String(loadError))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [reloadToken])

  const copyUrl = async (publication: ScriptPublication) => {
    const token = publicationTokens[publication.id]
    if (tokenCopyBlocked(publication, token)) {
      toast({ title: t('scriptshub.publish.token_missing'), tone: 'warning' })
      return
    }
    const ok = await copyText(publicationUrl(publication, token))
    toast({ title: ok ? t('scriptshub.publish.command_copied') : t('scriptshub.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }

  const toggleEnabled = async (publication: ScriptPublication, next: boolean) => {
    setBusyId(publication.id)
    try {
      await scriptshubApi.updatePublication(publication.id, { isEnabled: next })
      setItems((current) => current.map((entry) => entry.id === publication.id ? { ...entry, isEnabled: next } : entry))
    } catch (toggleError) {
      toast({ title: t('scriptshub.toast.action_failed'), description: toggleError instanceof Error ? toggleError.message : String(toggleError), tone: 'danger' })
    } finally {
      setBusyId(null)
    }
  }

  const unpublish = async (publication: ScriptPublication) => {
    const agreed = await confirm({
      title: t('scriptshub.publish.unpublish_title'),
      description: t('scriptshub.publish.unpublish_body'),
      confirmLabel: t('scriptshub.publish.unpublish'),
      tone: 'danger',
    })
    if (!agreed) return
    setBusyId(publication.id)
    try {
      await scriptshubApi.deletePublication(publication.id)
      setItems((current) => current.filter((entry) => entry.id !== publication.id))
    } catch (deleteError) {
      toast({ title: t('scriptshub.toast.action_failed'), description: deleteError instanceof Error ? deleteError.message : String(deleteError), tone: 'danger' })
    } finally {
      setBusyId(null)
    }
  }

  if (loading && items.length === 0) {
    return <div className="flex h-full items-center justify-center"><Spinner size={20} /></div>
  }
  if (error) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[length:var(--text-12-5)] text-[var(--danger)]">{error}</p>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setReloadToken((value) => value + 1)}>{t('scriptshub.common.retry')}</Button>
          <Button size="sm" variant="ghost" onClick={onBack}>{t('scriptshub.common.back')}</Button>
        </div>
      </div>
    )
  }

  return (
    <div aria-busy={loading} className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={13} aria-hidden="true" />} onClick={onBack}>
          {t('scriptshub.common.back')}
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('scriptshub.publications.title')}</h1>
          <p className="truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('scriptshub.publications.subtitle')}</p>
        </div>
        {loading && <div role="status" aria-label={t('common.loading')}><Spinner size={13} /></div>}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
        {items.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="min-w-[180px] flex-1">
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(0)
                }}
                leading={<Search size={13} aria-hidden="true" />}
                trailing={search ? (
                  <IconButton label={t('scriptshub.list.clear_search')} size="xs" onClick={() => { setSearch(''); setPage(0) }}>
                    <X size={11} aria-hidden="true" />
                  </IconButton>
                ) : undefined}
                aria-label={t('scriptshub.publications.search_label')}
                placeholder={t('scriptshub.publications.search_placeholder')}
              />
            </div>
            <span className="shrink-0 tabular text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('scriptshub.publications.page', { page: currentPage + 1, total: pageCount })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              icon={<ChevronLeft size={12} aria-hidden="true" />}
              disabled={currentPage <= 0}
              onClick={() => setPage(currentPage - 1)}
            >
              {t('scriptshub.publications.prev')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<ChevronRight size={12} aria-hidden="true" />}
              disabled={currentPage >= pageCount - 1}
              onClick={() => setPage(currentPage + 1)}
            >
              {t('scriptshub.publications.next')}
            </Button>
          </div>
        )}
        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-8 text-center">
            <Radio size={18} className="text-[var(--text-quaternary)]" aria-hidden="true" />
            <p className="text-[length:var(--text-12-5)] text-[var(--text-secondary)]">{t('scriptshub.publications.empty')}</p>
            <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('scriptshub.publications.empty_hint')}</p>
          </div>
        ) : filtered.length === 0 ? (
          <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-8 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">
            {t('scriptshub.publications.no_match')}
          </p>
        ) : (
          <ul className="space-y-2">
            {visible.map((publication) => {
              const live = publicationLive(publication)
              const busy = busyId === publication.id
              return (
                <li key={publication.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-3">
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <code className="min-w-0 truncate font-mono text-[length:var(--text-11-5)] text-[var(--text-primary)]">/{publication.path}</code>
                        <Badge tone={live ? 'success' : 'neutral'}>{t(live ? 'scriptshub.publish.active' : 'scriptshub.publish.paused')}</Badge>
                        <Badge tone={publication.visibility === 'token' ? 'warning' : 'neutral'}>
                          {t(publication.visibility === 'token' ? 'scriptshub.publish.token' : 'scriptshub.publish.public')}
                        </Badge>
                      </div>
                      <p className="mt-1 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {publication.snippetTitle} · {publication.fileName || t('scriptshub.publications.no_file')}
                      </p>
                      <p className="mt-0.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                        {t('scriptshub.publications.stats', {
                          downloads: formatNumber(publication.downloadCount),
                          visitors: formatNumber(publication.uniqueVisitors),
                        })}
                        {publication.expiresAt ? ` · ${t('scriptshub.publish.expires', { date: new Date(publication.expiresAt).toLocaleDateString() })}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Switch
                        checked={publication.isEnabled}
                        disabled={busy}
                        label={t('scriptshub.publish.enabled')}
                        onChange={(next) => void toggleEnabled(publication, next)}
                      />
                      <IconButton label={t('scriptshub.publish.copy_url')} size="sm" onClick={() => void copyUrl(publication)}>
                        <Link2 size={11} aria-hidden="true" />
                      </IconButton>
                      <IconButton label={t('scriptshub.publish.open_page')} size="sm" onClick={() => window.open(publicationDetailPath(publication.id), '_blank', 'noopener')}>
                        <ExternalLink size={11} aria-hidden="true" />
                      </IconButton>
                      <IconButton label={t('scriptshub.publish.unpublish')} size="sm" disabled={busy} onClick={() => void unpublish(publication)} className="text-[var(--danger)]">
                        <Trash2 size={11} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  {publication.shortlinkActive && publication.shortSlug && (
                    <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                      <Copy size={10} aria-hidden="true" />
                      <a href={`/l/${publication.shortSlug}`} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-[var(--accent)] hover:underline">
                        {`${window.location.origin}/l/${publication.shortSlug}`}
                      </a>
                    </div>
                  )}
                  <p className="sr-only">{publicationUrlPath(publication.path)}</p>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}