import { useEffect, useRef, useState } from 'react'
import { Calendar, Check, Code, Copy, Download, Edit3, ExternalLink, FileCode, FileText, Globe, History, Lock, Plus, Save, Trash2, Upload, X } from 'lucide-react'
import type { GistFile, GistFilesPatch, GistItem } from '@shared/development/github/types'
import { MAX_GIST_TOTAL_CONTENT_BYTES } from '@shared/development/github/limits'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { isImeComposing } from '../../../../lib/ime'
import { copyText } from '../../../../lib/clipboard'
import { Button, IconButton } from '../../../../components/primitives'
import { Input, Textarea } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { confirm, Menu, type MenuItem } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { useSession } from '../../../../store/session'
import { githubApi } from '../api'
import { formatDate, formatNumber } from '../lib/format'
import { renderGithubReadme } from '../lib/readme'
import { addGistFile, buildGistFilesPatch, gistFileIssueKey, GistFileError, normalizeGistFiles, removeGistFile, updateGistFile } from '../lib/gist-files'
import { GistCode } from './GistCode'
import { ReadmeBody } from './ReadmeBody'

const DRAFT_PREFIX = 'inkstone.development.github.gist-draft'
const MARKDOWN_FILE = /\.(md|markdown)$/i

interface GistDraft {
  description: string
  files: GistFile[]
}

function draftStorageKey(userId: string, gistId: string): string {
  return `${DRAFT_PREFIX}.${userId}.${gistId}`
}

function readGistDraft(key: string): GistDraft | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as { description?: unknown; files?: unknown }
    if (typeof record.description !== 'string' || !Array.isArray(record.files)) return null
    const files = record.files.filter((file): file is GistFile => Boolean(file) && typeof file === 'object' && typeof (file as GistFile).filename === 'string' && typeof (file as GistFile).content === 'string')
    return files.length > 0 ? { description: record.description, files } : null
  } catch (error) {
    console.warn('[inkstone] GitHub gist draft could not be read', error)
    return null
  }
}

function clearGistDraft(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch (error) {
    console.warn('[inkstone] GitHub gist draft could not be cleared', error)
  }
}

export function GistDetail({
  gist,
  notes,
  readOnly,
  exportsEnabled,
  exportable = true,
  onUpdateNotes,
  onUpdateGist,
  onDeleteGist,
  onOpenExportHistory,
  onOpenHistory,
  onPushToGithub,
}: {
  gist: GistItem | null
  notes: string
  readOnly: boolean
  exportsEnabled: boolean
  exportable?: boolean
  onUpdateNotes?: (notes: string) => void
  onUpdateGist?: (gist: GistItem, files: GistFilesPatch) => void | boolean | Promise<void | boolean>
  onDeleteGist?: (id: string) => void
  onOpenExportHistory?: () => void
  onOpenHistory?: () => void
  onPushToGithub?: () => Promise<void>
}) {
  const toast = useUi((state) => state.toast)
  const sessionUserId = useSession((state) => state.user?.id ?? 'anonymous')
  const [editing, setEditing] = useState(false)
  const [editFiles, setEditFiles] = useState<GistFile[]>([])
  const [editDescription, setEditDescription] = useState('')
  const [selectedFile, setSelectedFile] = useState(0)
  const [markdownPreview, setMarkdownPreview] = useState(false)
  const [editingNotes, setEditingNotes] = useState(false)
  const [notesDraft, setNotesDraft] = useState(notes)
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pushing, setPushing] = useState(false)
  const exportAnchor = useRef<HTMLButtonElement>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    setEditing(false)
    setSelectedFile(0)
    setMarkdownPreview(false)
    setEditingNotes(false)
  }, [gist?.id])
  useEffect(() => setNotesDraft(notes), [notes])
  useEffect(() => {
    if (!gist) return
    if (selectedFile >= gist.files.length) setSelectedFile(Math.max(0, gist.files.length - 1))
  }, [gist, selectedFile])
  useEffect(() => {
    setMarkdownPreview(false)
  }, [selectedFile])
  useEffect(() => {
    if (!editing || !gist) return
    const key = draftStorageKey(sessionUserId, gist.id)
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify({ description: editDescription, files: editFiles } satisfies GistDraft))
      } catch (error) {
        console.warn('[inkstone] GitHub gist draft could not be saved', error)
      }
    }, 400)
    return () => window.clearTimeout(timer)
  }, [editing, gist, editDescription, editFiles, sessionUserId])

  if (!gist) return <Empty art="select" title={t('development.github.gists.select_hint')} />

  const files = editing ? editFiles : gist.files
  const current = files[selectedFile]
  const startEdit = () => {
    const draft = readGistDraft(draftStorageKey(sessionUserId, gist.id))
    if (draft) {
      setEditFiles(draft.files.map((file) => ({ ...file })))
      setEditDescription(draft.description)
      setSelectedFile(0)
      toast({ title: t('development.github.gists.draft_restored'), tone: 'default' })
    } else {
      setEditFiles(gist.files.map((file) => ({ ...file })))
      setEditDescription(gist.description)
    }
    setEditing(true)
  }
  const cancelEdit = async () => {
    if (!gist) return
    const key = draftStorageKey(sessionUserId, gist.id)
    if (editDescription !== gist.description || JSON.stringify(editFiles) !== JSON.stringify(gist.files)) {
      const ok = await confirm({
        title: t('development.github.gists.discard_title'),
        description: t('development.github.gists.discard_desc'),
        confirmLabel: t('common.discard_changes'),
        tone: 'danger',
      })
      if (!ok) return
    }
    clearGistDraft(key)
    setEditing(false)
  }
  const markdownHtml = !editing && markdownPreview && current && MARKDOWN_FILE.test(current.filename) && current.content
    ? renderGithubReadme(current.content, { fullName: gist.id, defaultBranch: '' }, '')
    : ''
  const updateFile = (index: number, patch: Partial<Pick<GistFile, 'filename' | 'content'>>) => {
    setEditFiles((previous) => updateGistFile(previous, index, patch))
  }
  const issueMessage = (issue: GistFileError): string =>
    t(gistFileIssueKey(issue.issue), { limit: Math.round(MAX_GIST_TOTAL_CONTENT_BYTES / 1024) })
  const addFile = () => {
    try {
      const next = addGistFile(editFiles)
      setEditFiles(next)
      setSelectedFile(next.length - 1)
    } catch (cause) {
      if (cause instanceof GistFileError) toast({ title: issueMessage(cause), tone: 'danger' })
    }
  }
  const removeFile = (index: number) => {
    const next = removeGistFile(editFiles, index)
    setEditFiles(next)
    setSelectedFile(Math.min(selectedFile, next.length - 1))
  }
  const save = async () => {
    if (!onUpdateGist) return
    const drafts = editFiles.filter((file) => file.filename.trim())
    if (drafts.length === 0) {
      toast({ title: t('development.github.gists.filename_required'), tone: 'danger' })
      return
    }
    let normalized: GistFile[]
    try {
      normalized = normalizeGistFiles(drafts)
    } catch (cause) {
      if (cause instanceof GistFileError) toast({ title: issueMessage(cause), tone: 'danger' })
      else toast({ title: t('development.github.gists.update_failed'), tone: 'danger' })
      return
    }
    setSaving(true)
    try {
      const filesPatch = buildGistFilesPatch(gist.files, normalized)
      const saved = await onUpdateGist({ ...gist, description: editDescription.trim(), files: normalized, fileCount: normalized.length, updatedAt: new Date().toISOString() }, filesPatch)
      if (saved === false) return
      clearGistDraft(draftStorageKey(sessionUserId, gist.id))
      setEditing(false)
      if (selectedFile >= normalized.length) setSelectedFile(0)
    } catch (cause) {
      toast({
        title: t('development.github.gists.update_failed'),
        description: cause instanceof Error ? cause.message : undefined,
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }
  const copyContent = async () => {
    if (!current?.content) return
    const ok = await copyText(current.content)
    setCopied(ok)
    if (ok) window.setTimeout(() => setCopied(false), 1500)
    else toast({ title: t('development.github.common.copy_failed'), tone: 'danger' })
  }
  const copyAll = async () => {
    if (!gist) return
    const text = gist.files.map((file) => `===== ${file.filename} =====\n${file.content}`).join('\n\n')
    const ok = await copyText(text)
    toast({ title: ok ? t('development.github.gists.all_copied') : t('development.github.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }
  const downloadCurrent = () => {
    if (!current) return
    const url = URL.createObjectURL(new Blob([current.content], { type: 'text/plain;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = current.filename
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const exportGist = async (format: 'json' | 'md' | 'txt') => {
    if (!gist) return
    setExporting(true)
    try {
      const file = await githubApi.createExport(gist.id, format)
      const anchor = document.createElement('a')
      anchor.href = githubApi.exportUrl(file.id)
      anchor.download = file.filename
      anchor.rel = 'noopener noreferrer'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      toast({ title: t('development.github.gists.export_done'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('development.github.gists.export_failed'), description: cause instanceof Error ? cause.message : undefined, tone: 'danger' })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="h-full min-w-0 overflow-y-auto overscroll-contain" data-slot="gist-detail" onKeyDown={(event) => {
      if (isImeComposing(event)) return
      if (!editing) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
      } else if (event.key === 'Escape' && !saving) {
        event.preventDefault()
        void cancelEdit()
      }
    }}>
      <div className="border-b border-[var(--border-subtle)] p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {editing ? <Input value={editDescription} onChange={(event) => setEditDescription(event.target.value)} placeholder={t('development.github.gists.description_placeholder')} className="h-8" /> : <div className="flex flex-wrap items-center gap-2"><span className={cn('inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[length:var(--text-11)] font-medium', gist.isPublic ? 'bg-[color-mix(in_oklab,var(--success)_14%,transparent)] text-[var(--success)]' : 'bg-[color-mix(in_oklab,var(--warning)_14%,transparent)] text-[var(--warning)]')}>{gist.isPublic ? <><Globe size={10} />{t('development.github.gists.public')}</> : <><Lock size={10} />{t('development.github.gists.secret')}</>}</span>{!readOnly && gist.owner && <span className="inline-flex shrink-0 items-center rounded bg-[var(--bg-raised)] px-1.5 py-0.5 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">{t('development.github.gists.local_snapshot')}</span>}<h2 className="min-w-0 truncate text-[length:var(--text-15)] font-semibold" title={gist.description || gist.id}>{gist.description || gist.id}</h2></div>}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {gist.owner && <span>{gist.owner.login}</span>}
              {gist.url && <a href={gist.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"><ExternalLink size={10} />{t('development.github.gists.view_on_github')}</a>}
              <span className="inline-flex items-center gap-1"><Calendar size={10} />{t('development.github.gists.updated_at', { date: formatDate(gist.updatedAt) })}</span>
              <span className="inline-flex items-center gap-1"><FileCode size={10} />{t('development.github.gists.file_count', { count: gist.fileCount })}</span>
            </div>
          </div>
          <div className="flex shrink-0 gap-1">
            {!readOnly && onUpdateGist && (editing ? <>
              <Button variant="secondary" size="sm" onClick={() => void cancelEdit()} disabled={saving}><X size={12} />{t('common.cancel')}</Button>
              <Button size="sm" title={t('development.github.gists.save_shortcut')} onClick={() => void save()} disabled={saving} loading={saving}><Save size={12} />{t('common.save')}</Button>
            </> : <Button variant="secondary" size="sm" onClick={startEdit}><Edit3 size={12} />{t('common.edit')}</Button>)}
            {!editing && onOpenHistory && <Button variant="secondary" size="sm" onClick={onOpenHistory}><History size={12} />{t('development.github.gists.history_title')}</Button>}
            {!readOnly && exportable && exportsEnabled && !editing && <><Button ref={exportAnchor} variant="secondary" size="sm" onClick={() => setExportOpen(true)} loading={exporting}><Download size={12} />{t('development.github.gists.export')}</Button><Menu anchor={exportAnchor} open={exportOpen} onClose={() => setExportOpen(false)} items={[{ id: 'json', label: t('development.github.gists.export_json'), onSelect: () => void exportGist('json') }, { id: 'md', label: t('development.github.gists.export_md'), onSelect: () => void exportGist('md') }, { id: 'txt', label: t('development.github.gists.export_txt'), onSelect: () => void exportGist('txt') }, ...(onOpenExportHistory ? [{ id: 'history', label: t('development.github.gists.exports_title'), icon: <History size={13} />, separatorBefore: true, onSelect: onOpenExportHistory }] : [])] satisfies MenuItem[]} align="end" width={200} label={t('development.github.gists.export')} /></>}
            {!readOnly && onDeleteGist && !editing && <IconButton label={t('common.delete')} size="sm" onClick={() => onDeleteGist(gist.id)}><Trash2 size={13} /></IconButton>}
          </div>
        </div>
      </div>

      {readOnly && <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.gists.read_only')}</div>}
      {!readOnly && gist.owner && <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><span className="min-w-0 flex-1">{t('development.github.gists.local_snapshot_desc')}</span>{onPushToGithub && <Button variant="secondary" size="sm" loading={pushing} disabled={pushing} onClick={() => { setPushing(true); void onPushToGithub().finally(() => setPushing(false)) }}><Upload size={12} />{t('development.github.gists.push_to_github')}</Button>}</div>}
      <div className="border-b border-[var(--border-subtle)] p-3">
        <div className="mb-2 flex items-center gap-2"><FileCode size={14} className="text-[var(--text-tertiary)]" /><span className="text-[length:var(--text-13)] font-semibold">{t('development.github.gists.files')}</span><span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">({files.length})</span>{editing ? <Button variant="secondary" size="sm" className="ml-auto" onClick={addFile}><Plus size={11} />{t('development.github.gists.add_file')}</Button> : <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void copyAll()}><Copy size={11} />{t('development.github.gists.copy_all')}</Button>}</div>
        <div className="flex flex-wrap gap-1.5">
          {files.map((file, index) => (
            <div key={`${file.filename}-${index}`} className={cn('inline-flex items-center rounded-[var(--r-md)] border', index === selectedFile ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)]')}>
              <button type="button" onClick={() => setSelectedFile(index)} className={cn('inline-flex max-w-40 items-center gap-1 px-2 py-1 text-[length:var(--text-11)]', index === selectedFile ? 'text-[var(--accent-on-soft)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]')}><FileCode size={10} /><span className="truncate">{file.filename || t('development.github.gists.unnamed')}</span></button>
              {editing && files.length > 1 && <IconButton label={t('common.delete')} size="sm" onClick={() => removeFile(index)}><Trash2 size={10} /></IconButton>}
            </div>
          ))}
        </div>
      </div>

      <div className="p-4">
        {current ? <div className="space-y-2">
          <div className="flex items-center gap-2">
            {editing ? <><Input value={current.filename} onChange={(event) => updateFile(selectedFile, { filename: event.target.value })} placeholder={t('development.github.gists.filename_placeholder')} className="h-8 flex-1 text-[length:var(--text-11)]" /><span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{current.language}</span></> : <><span className="min-w-0 truncate text-[length:var(--text-13)] font-medium">{current.filename}</span><span className="shrink-0 rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{current.language ?? 'Text'}</span><span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{formatNumber(current.size)} {t('development.github.gists.bytes')}</span>{MARKDOWN_FILE.test(current.filename) && current.content && <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setMarkdownPreview((value) => !value)}>{markdownPreview ? <><Code size={11} />{t('development.github.gists.code_view')}</> : <><FileText size={11} />{t('common.preview')}</>}</Button>}<Button variant="ghost" size="sm" className={MARKDOWN_FILE.test(current.filename) && current.content ? '' : 'ml-auto'} onClick={() => void copyContent()} disabled={!current.content}>{copied ? <><Check size={11} className="text-[var(--success)]" />{t('development.github.gists.copied')}</> : <><Copy size={11} />{t('development.github.gists.copy_content')}</>}</Button><IconButton label={t('development.github.gists.download_file')} size="sm" onClick={downloadCurrent}><Download size={11} /></IconButton></>}
          </div>
          {editing ? <Textarea value={current.content} onChange={(event) => updateFile(selectedFile, { content: event.target.value })} placeholder={t('development.github.gists.content_placeholder')} className="min-h-[280px] font-mono text-[length:var(--text-11)]" /> : markdownHtml ? <div className="max-h-[55vh] overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3"><ReadmeBody html={markdownHtml} /></div> : <div className="ink-prose"><pre className="max-h-[55vh] overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3 text-[length:var(--text-11)] leading-relaxed">{current.content ? <GistCode content={current.content} language={current.language} /> : <code className="font-mono">{t('development.github.gists.empty_file')}</code>}</pre></div>}
        </div> : <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] p-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.gists.no_files')}</p>}
      </div>

      {!readOnly && onUpdateNotes && <div className="border-t border-[var(--border-subtle)] p-4">
        <div className="mb-2 flex items-center gap-2"><FileText size={14} className="text-[var(--text-tertiary)]" /><span className="text-[length:var(--text-13)] font-semibold">{t('development.github.gists.notes')}</span>{!editingNotes && <Button variant="ghost" size="sm" className="ml-auto" onClick={() => { setNotesDraft(notes); setEditingNotes(true) }}><Edit3 size={11} />{t('common.edit')}</Button>}</div>
        {editingNotes ? <div className="space-y-2"><Textarea value={notesDraft} onChange={(event) => setNotesDraft(event.target.value)} placeholder={t('development.github.gists.notes_placeholder')} className="min-h-20 text-[length:var(--text-11)]" autoFocus /><div className="flex justify-end gap-1"><Button variant="secondary" size="sm" onClick={() => setEditingNotes(false)}>{t('common.cancel')}</Button><Button size="sm" onClick={() => { onUpdateNotes(notesDraft); setEditingNotes(false) }}><Save size={11} />{t('common.save')}</Button></div></div> : notes ? <p className="whitespace-pre-wrap text-[length:var(--text-11)] text-[var(--text-secondary)]">{notes}</p> : <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.github.gists.no_notes')}</p>}
      </div>}
    </div>
  )
}
