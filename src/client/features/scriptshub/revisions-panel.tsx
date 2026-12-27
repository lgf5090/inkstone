/**
 * The version history of one snippet, in place rather than in a dialog.
 *
 * The list is the left column and the diff is the page: selecting a version reads it, reads the one
 * before it, and draws the lines that version itself added or removed, the way a commit reads on
 * GitHub. The line counts on the list come from the server, written once when the version was made,
 * so opening the panel does not re-diff the whole history. Restoring is a new version, never a
 * rewind; the way forward stays readable.
 */
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Copy, RotateCcw, Search, Shield, ShieldOff, Wand2, X } from 'lucide-react'
import { diffLines } from 'diff'
import type {
  ScriptRevisionMeta,
  ScriptRevisionSnapshot,
  ScriptSnippetDetail,
  ScriptFile,
} from '@shared/scriptshub/types'
import { t } from '../../lib/i18n'
import { isImeComposing } from '../../lib/ime'
import { relativeTime, fullTime } from '../../lib/time'
import { cn } from '../../lib/cn'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Input } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { confirm, Tooltip } from '../../components/overlay'
import { copyText } from '../../lib/clipboard'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'
import { scriptshubApi } from './api'
import { useScriptsHub } from './store'

const SOURCE_KEYS = {
  create: 'scriptshub.revisions.source_create',
  save: 'scriptshub.revisions.source_save',
  restore: 'scriptshub.revisions.source_restore',
  import: 'scriptshub.revisions.source_import',
  overwrite: 'scriptshub.revisions.source_overwrite',
} as const

const MAX_DIFF_LINES = 900

type DiffLine = { kind: 'context' | 'added' | 'removed', oldLine: number | null, newLine: number | null, text: string }

function buildDiff(before: string, after: string): { rows: DiffLine[]; added: number; removed: number; truncated: number } {
  const rows: DiffLine[] = []
  let oldLine = 1
  let newLine = 1
  let added = 0
  let removed = 0
  let truncated = 0
  for (const part of diffLines(before, after)) {
    const lines = part.value.split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    if (part.removed) {
      for (const text of lines) {
        removed += 1
        if (rows.length < MAX_DIFF_LINES) rows.push({ kind: 'removed', oldLine: oldLine++, newLine: null, text })
        else truncated += 1
      }
    } else if (part.added) {
      for (const text of lines) {
        added += 1
        if (rows.length < MAX_DIFF_LINES) rows.push({ kind: 'added', oldLine: null, newLine: newLine++, text })
        else truncated += 1
      }
    } else {
      for (const text of lines) {
        if (rows.length < MAX_DIFF_LINES) rows.push({ kind: 'context', oldLine: oldLine++, newLine: newLine++, text })
        else truncated += 1
      }
    }
  }
  return { rows, added, removed, truncated }
}

function fileChanges(previous: { content: string } | null, current: ScriptFile | null): { added: number; removed: number } {
  if (!previous) return { added: current ? current.content.replace(/\n$/, '').split('\n').length : 0, removed: 0 }
  if (!current) return { added: 0, removed: previous.content.replace(/\n$/, '').split('\n').length }
  let added = 0
  let removed = 0
  for (const part of diffLines(previous.content, current.content)) {
    const count = part.value ? part.value.replace(/\n$/, '').split('\n').length : 0
    if (part.added) added += count
    else if (part.removed) removed += count
  }
  return { added, removed }
}

type CompareChoice = 'empty' | 'draft' | number

type DraftCompareFile = { id?: string; name: string; content: string }

export function RevisionsPanel({ detail, activeFileId, draftFiles, confirmDiscard, onRestored, onClose }: {
  detail: ScriptSnippetDetail
  activeFileId: string | null
  draftFiles?: readonly DraftCompareFile[]
  confirmDiscard?: () => Promise<boolean>
  onRestored?: () => void
  onClose: () => void
}) {
  const toast = useUi((state) => state.toast)
  const user = useSession((state) => state.user)
  const [revisions, setRevisions] = useState<ScriptRevisionMeta[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [snapshot, setSnapshot] = useState<ScriptRevisionSnapshot | null>(null)
  const [baseChoice, setBaseChoice] = useState<CompareChoice>('empty')
  const [baseSnapshot, setBaseSnapshot] = useState<ScriptRevisionSnapshot | null>(null)
  const [baseLoading, setBaseLoading] = useState(false)
  const [fileId, setFileId] = useState<string | null>(activeFileId)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [protectionBusy, setProtectionBusy] = useState(false)
  const [search, setSearch] = useState('')
  const author = user?.name || user?.username || t('scriptshub.revisions.author_you')

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setSnapshot(null)
    setBaseSnapshot(null)
    void scriptshubApi.revisions(detail.id).then((response) => {
      if (!alive) return
      setRevisions(response.revisions)
      const newest = response.revisions[0]?.version ?? null
      setSelected(newest)
      if (newest !== null) {
        setBaseChoice(response.revisions.find((entry) => entry.version === newest - 1) ? newest - 1 : 'empty')
      }
    }).catch((loadError: unknown) => {
      if (alive) setError(loadError instanceof Error ? loadError.message : String(loadError))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [detail.id])

  useEffect(() => {
    if (selected === null) return
    let alive = true
    setLoading(true)
    setError(null)
    setSnapshot(null)
    void scriptshubApi.readRevision(detail.id, selected).then((read) => {
      if (!alive) return
      setSnapshot(read)
      setFileId((current) => {
        if (current && read.files.some((file) => file.id === current)) return current
        return read.files.find((file) => file.id === activeFileId)?.id ?? read.files[0]?.id ?? null
      })
    }).catch((readError: unknown) => {
      if (alive) setError(readError instanceof Error ? readError.message : String(readError))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [activeFileId, detail.id, selected])

  useEffect(() => {
    if (typeof baseChoice !== 'number') {
      setBaseSnapshot(null)
      setBaseLoading(false)
      return
    }
    let alive = true
    setBaseLoading(true)
    setBaseSnapshot(null)
    void scriptshubApi.readRevision(detail.id, baseChoice).then((read) => {
      if (alive) setBaseSnapshot(read)
    }).catch((readError: unknown) => {
      if (alive) {
        setBaseSnapshot(null)
        toast({
          title: t('scriptshub.revisions.compare_load_failed'),
          description: readError instanceof Error ? readError.message : String(readError),
          tone: 'danger',
        })
      }
    }).finally(() => {
      if (alive) setBaseLoading(false)
    })
    return () => {
      alive = false
    }
  }, [baseChoice, detail.id, toast])

  const snapshotCurrent = snapshot?.version === selected
  const currentFile = snapshotCurrent
    ? snapshot?.files.find((file) => file.id === fileId) ?? snapshot?.files[0] ?? null
    : null
  const baseFile = useMemo(() => {
    if (!currentFile) return null
    if (baseChoice === 'empty') return null
    if (baseChoice === 'draft') {
      const match = draftFiles?.find((file) => (file.id && file.id === currentFile.id) || file.name === currentFile.name)
      return match ? { id: match.id ?? currentFile.id, name: match.name, content: match.content } : null
    }
    return baseSnapshot?.files.find((entry) => entry.id === currentFile.id)
      ?? baseSnapshot?.files.find((entry) => entry.name === currentFile.name)
      ?? null
  }, [baseChoice, baseSnapshot, currentFile, draftFiles])
  const diff = useMemo(
    () => currentFile ? buildDiff(baseFile?.content ?? '', currentFile.content) : null,
    [baseFile, currentFile],
  )
  const baseOptions = useMemo(() => [
    { value: 'empty', label: t('scriptshub.revisions.compare_empty') },
    { value: 'draft', label: t('scriptshub.revisions.compare_draft') },
    ...revisions.map((revision) => ({
      value: String(revision.version),
      label: t('scriptshub.revisions.compare_version', { version: revision.version }),
    })),
  ], [revisions])
  const baseSelectValue = typeof baseChoice === 'number' ? String(baseChoice) : baseChoice
  const comparing = loading || baseLoading
  const filteredRevisions = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!needle) return revisions
    return revisions.filter((revision) =>
      String(revision.version).includes(needle)
      || revision.description.toLowerCase().includes(needle)
      || t(SOURCE_KEYS[revision.source]).toLowerCase().includes(needle),
    )
  }, [revisions, search])

  const chooseVersion = (version: number) => {
    setSnapshot(null)
    setBaseChoice(version > 1 ? version - 1 : 'empty')
    setSelected(version)
  }

  const restore = async () => {
    if (selected === null || loading || !snapshot || snapshot.version !== selected) return
    const agreed = await confirm({
      title: t('scriptshub.revisions.restore_title', { version: selected }),
      description: t('scriptshub.revisions.restore_body'),
      confirmLabel: t('scriptshub.revisions.restore'),
    })
    if (!agreed) return
    if (confirmDiscard && !await confirmDiscard()) return
    setRestoring(true)
    try {
      await scriptshubApi.restoreRevision(detail.id, selected)
      await useScriptsHub.getState().select(detail.id)
      onRestored?.()
      toast({ title: t('scriptshub.revisions.restored'), tone: 'success' })
      onClose()
    } catch (restoreError) {
      toast({
        title: t('scriptshub.revisions.restore_failed'),
        description: restoreError instanceof Error ? restoreError.message : String(restoreError),
        tone: 'danger',
      })
    } finally {
      setRestoring(false)
    }
  }

  const toggleProtected = async () => {
    if (selected === null || !snapshotCurrent || !snapshot) return
    setProtectionBusy(true)
    try {
      const updated = await scriptshubApi.setRevisionProtected(detail.id, selected, !snapshot.isProtected)
      setRevisions((current) => current.map((entry) => entry.version === updated.version ? updated : entry))
      setSnapshot((current) => current ? { ...current, isProtected: updated.isProtected } : current)
      toast({ title: t(updated.isProtected ? 'scriptshub.revisions.protected' : 'scriptshub.revisions.unprotected'), tone: 'success' })
    } catch (error) {
      toast({ title: t('scriptshub.revisions.protection_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setProtectionBusy(false)
    }
  }

  const copyVersion = async () => {
    if (!currentFile) return
    const ok = await copyText(currentFile.content)
    toast({ title: ok ? t('scriptshub.editor.copied') : t('scriptshub.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] px-3">
        <IconButton label={t('scriptshub.revisions.back_to_code')} onClick={onClose}>
          <ArrowLeft size={15} aria-hidden="true" />
        </IconButton>
        <Wand2 size={14} aria-hidden="true" className="text-[var(--accent)]" />
        <h2 className="min-w-0 flex-1 truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('scriptshub.revisions.title')}
        </h2>
        <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {t('scriptshub.revisions.count', { count: revisions.length })}
        </span>
        <IconButton
          label={t(snapshot?.isProtected ? 'scriptshub.revisions.unprotect' : 'scriptshub.revisions.protect')}
          disabled={!snapshotCurrent || protectionBusy}
          onClick={() => void toggleProtected()}
        >
          {snapshot?.isProtected ? <ShieldOff size={14} aria-hidden="true" /> : <Shield size={14} aria-hidden="true" />}
        </IconButton>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="max-h-[40%] shrink-0 overflow-y-auto border-b border-[var(--border-subtle)] p-1.5 md:max-h-none md:w-[262px] md:border-r md:border-b-0">
          {revisions.length > 0 && (
            <div className="mb-1.5">
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return
                  if (event.key === 'Enter' && filteredRevisions.length > 0) chooseVersion(filteredRevisions[0]!.version)
                  if (event.key === 'Escape' && search) {
                    event.preventDefault()
                    setSearch('')
                  }
                }}
                leading={<Search size={12} aria-hidden="true" />}
                trailing={search ? (
                  <IconButton label={t('scriptshub.list.clear_search')} size="xs" onClick={() => setSearch('')}>
                    <X size={10} aria-hidden="true" />
                  </IconButton>
                ) : undefined}
                aria-label={t('scriptshub.revisions.search_label')}
                placeholder={t('scriptshub.revisions.search_placeholder')}
              />
            </div>
          )}
          {loading && revisions.length === 0 && <div className="flex justify-center py-6"><Spinner size={16} /></div>}
          {!loading && !error && revisions.length === 0 && (
            <p className="px-2 py-6 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('scriptshub.revisions.empty')}</p>
          )}
          {!loading && revisions.length > 0 && filteredRevisions.length === 0 && (
            <p className="px-2 py-6 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('scriptshub.revisions.search_empty')}</p>
          )}
          {filteredRevisions.map((revision) => (
            <button
              key={revision.version}
              type="button"
              onClick={() => chooseVersion(revision.version)}
              aria-pressed={selected === revision.version}
              className={cn(
                'flex w-full flex-col gap-0.5 rounded-[var(--r-sm)] px-2 py-1.5 text-left',
                selected === revision.version ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <span className="flex items-center gap-1.5 text-[length:var(--text-11-5)] font-medium">
                <span className="min-w-0 flex-1 truncate">{t('scriptshub.revisions.version', { version: revision.version })}</span>
                {(revision.added > 0 || revision.removed > 0) && (
                  <span className="shrink-0 tabular text-[length:var(--text-10)]">
                    <span className="text-[var(--success)]">+{revision.added}</span>
                    {' '}
                    <span className="text-[var(--danger)]">−{revision.removed}</span>
                  </span>
                )}
              </span>
              <span className="truncate text-[length:var(--text-10)] text-[var(--text-quaternary)]">
                <Tooltip label={fullTime(revision.createdAt)} side="bottom">
                  <span>{relativeTime(revision.createdAt)}</span>
                </Tooltip>
                {' · '}{author}{' · '}{t(SOURCE_KEYS[revision.source])}
              </span>
              {revision.description && (
                <span className="truncate text-[length:var(--text-10)] text-[var(--text-quaternary)]">{revision.description}</span>
              )}
            </button>
          ))}
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {error && <p role="alert" className="px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
          {snapshot && (
            <>
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-2">
                {snapshot.files.map((file) => {
                  const base = baseChoice === 'draft'
                    ? draftFiles?.find((entry) => (entry.id && entry.id === file.id) || entry.name === file.name) ?? null
                    : baseChoice === 'empty'
                      ? null
                      : baseSnapshot?.files.find((entry) => entry.id === file.id)
                        ?? baseSnapshot?.files.find((entry) => entry.name === file.name)
                        ?? null
                  const counts = fileChanges(base, file)
                  return (
                    <button
                      key={file.id}
                      type="button"
                      onClick={() => setFileId(file.id)}
                      aria-pressed={file.id === currentFile?.id}
                      className={cn(
                        'flex items-center gap-1.5 rounded-[var(--r-sm)] px-2 py-1 text-[length:var(--text-11)]',
                        file.id === currentFile?.id ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]',
                      )}
                    >
                      <span className="max-w-[180px] truncate">{file.name}</span>
                      {(counts.added > 0 || counts.removed > 0) && (
                        <span className="tabular text-[length:var(--text-10)]">
                          <span className="text-[var(--success)]">+{counts.added}</span>
                          {' '}
                          <span className="text-[var(--danger)]">−{counts.removed}</span>
                        </span>
                      )}
                    </button>
                  )
                })}
                <div className="ml-auto flex items-center gap-1">
                  <SelectMenu
                    size="sm"
                    width={170}
                    label={t('scriptshub.revisions.compare_base')}
                    value={baseSelectValue}
                    disabled={revisions.length === 0 || loading}
                    onChange={(value) => setBaseChoice(value === 'draft' ? 'draft' : value === 'empty' ? 'empty' : Number(value))}
                    options={baseOptions}
                    className="w-[138px]"
                  />
                  {diff && !comparing && (
                    <span className="shrink-0 tabular text-[length:var(--text-10-5)]">
                      <span className="text-[var(--success)]">+{diff.added}</span>{' '}
                      <span className="text-[var(--danger)]">−{diff.removed}</span>
                    </span>
                  )}
                  <Button size="sm" variant="ghost" icon={<Copy size={12} aria-hidden="true" />} onClick={() => void copyVersion()}>
                    {t('scriptshub.revisions.copy_body')}
                  </Button>
                  <Button size="sm" variant="secondary" loading={restoring} icon={<RotateCcw size={12} aria-hidden="true" />} onClick={() => void restore()}>
                    {t('scriptshub.revisions.restore')}
                  </Button>
                </div>
              </div>
              {comparing && <div className="flex flex-1 items-center justify-center"><Spinner size={16} /></div>}
              {!comparing && diff && diff.rows.length === 0 && (
                <p className="m-3 rounded-[var(--r-md)] bg-[var(--bg-raised)] p-3 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                  {t('scriptshub.revisions.identical')}
                </p>
              )}
              {!comparing && diff && diff.rows.length > 0 && (
                <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-inset)]">
                  <table className="w-full border-collapse font-mono text-[length:var(--text-11-5)]">
                    <tbody>
                      {diff.rows.map((row, index) => (
                        <tr
                          key={index}
                          className={cn(
                            row.kind === 'added' ? 'bg-[color-mix(in_oklab,var(--success)_12%,transparent)]' : row.kind === 'removed' ? 'bg-[var(--danger-soft)]' : undefined,
                          )}
                        >
                          <td className="w-10 select-none border-r border-[var(--border-subtle)] px-1.5 text-right align-top tabular text-[var(--text-quaternary)]">{row.oldLine ?? ''}</td>
                          <td className="w-10 select-none border-r border-[var(--border-subtle)] px-1.5 text-right align-top tabular text-[var(--text-quaternary)]">{row.newLine ?? ''}</td>
                          <td className={cn('w-4 select-none px-1 align-top', row.kind === 'added' ? 'text-[var(--success)]' : row.kind === 'removed' ? 'text-[var(--danger)]' : 'text-transparent')}>
                            {row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ''}
                          </td>
                          <td className="whitespace-pre-wrap break-all px-1 align-top text-[var(--text-primary)]">{row.text || ' '}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {diff.truncated > 0 && (
                    <p className="px-3 py-2 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                      {t('scriptshub.revisions.truncated', { count: diff.truncated })}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
          {!snapshot && !error && (
            <div className="flex flex-1 items-center justify-center"><Spinner size={16} /></div>
          )}
        </main>
      </div>
    </div>
  )
}
