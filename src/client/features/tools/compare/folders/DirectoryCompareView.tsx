/**
 * Two folders compared as trees.
 *
 * Each side is reduced to a manifest while the folder is picked — path, size, hash — and the two
 * manifests are compared by path. The screen draws the union as one tree with two columns, so a
 * reader sees "this file exists on the left only" without opening two windows and counting. Rows
 * also open into the text or image comparison when the file behind them is still in memory.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { ChevronRight, Download, FolderOpen, FolderTree } from 'lucide-react'
import { Button } from '../../../../components/primitives'
import { Empty } from '../../../../components/feedback'
import { cn } from '../../../../lib/cn'
import { treeIndent } from '../../../../lib/tree/indent'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import type { DirCompareResult, DirManifest, DirStatus, DirTreeNode } from '@shared/tools/compare/types'
import { TEXT_LIMITS } from '@shared/tools/compare/types'
import { compareDirectories } from '@shared/tools/compare/directory'
import { isImageName } from '@shared/tools/compare/schemas'
import { decodeFile, fileMapFor, inspectTextFile, manifestFromEntry, manifestFromFiles, type ManifestProgress } from '../lib/files'
import { useCompareStore } from '../store'
import { compareApi } from '../api'
import { SaveDialog } from '../components/SaveDialog'
import { downloadBlob, markdownFence, safeFilename } from '../lib/download'
import { useRecordRun } from '../lib/use-record-run'

type Side = 'left' | 'right'
type StatusFilter = 'all' | DirStatus

const STATUS_STYLE: Readonly<Record<DirTreeNode['status'], string>> = {
  same: 'text-[var(--text-tertiary)]',
  different: 'text-[var(--warning)]',
  left_only: 'text-[var(--accent)]',
  right_only: 'text-[var(--accent)]',
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'mdx', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts',
  'css', 'scss', 'less', 'html', 'htm', 'xml', 'svg', 'yaml', 'yml', 'toml', 'ini', 'conf', 'env', 'properties',
  'py', 'sh', 'bash', 'zsh', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'sql', 'csv', 'log', 'patch', 'diff', 'vue', 'svelte',
])

function looksLikeText(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return true
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

function matchesFilter(node: DirTreeNode, filter: StatusFilter, hideSame: boolean): boolean {
  if (!node.isFile) return true
  if (hideSame && node.status === 'same') return false
  return filter === 'all' || node.status === filter
}

/** Keeps only rows that match, plus the folders that contain at least one matching row. */
function filterTree(nodes: readonly DirTreeNode[], filter: StatusFilter, hideSame: boolean): DirTreeNode[] {
  if (filter === 'all' && !hideSame) return [...nodes]
  const out: DirTreeNode[] = []
  for (const node of nodes) {
    if (node.isFile) {
      if (matchesFilter(node, filter, hideSame)) out.push(node)
      continue
    }
    const children = filterTree(node.children, filter, hideSame)
    if (children.length) out.push({ ...node, children })
  }
  return out
}

interface FlatRow {
  node: DirTreeNode
  depth: number
  hasChildren: boolean
}

function flattenVisible(nodes: readonly DirTreeNode[], expanded: ReadonlySet<string>, depth = 0, out: FlatRow[] = []): FlatRow[] {
  for (const node of nodes) {
    const hasChildren = !node.isFile && node.children.length > 0
    out.push({ node, depth, hasChildren })
    if (hasChildren && expanded.has(node.path)) flattenVisible(node.children, expanded, depth + 1, out)
  }
  return out
}

function collectFolderPaths(nodes: readonly DirTreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.isFile) continue
    if (node.children.length) out.push(node.path)
    collectFolderPaths(node.children, out)
  }
  return out
}

function entryBytes(manifest: DirManifest | null): number {
  if (!manifest) return 0
  return manifest.entries.reduce((sum, entry) => sum + entry.size, 0)
}

export function DirectoryCompareView({ onOpenText, onOpenImage }: { onOpenText?: () => void, onOpenImage?: () => void } = {}) {
  const [left, setLeft] = useState<DirManifest | null>(null)
  const [right, setRight] = useState<DirManifest | null>(null)
  const [result, setResult] = useState<DirCompareResult | null>(null)
  const [progress, setProgress] = useState<{ left: ManifestProgress | null, right: ManifestProgress | null }>({ left: null, right: null })
  const [busy, setBusy] = useState({ left: false, right: false })
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [hideSame, setHideSame] = useState(false)
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  const token = useRef({ left: 0, right: 0 })
  const progressTimer = useRef<number | null>(null)
  const stagedProgress = useRef<{ left: ManifestProgress | null, right: ManifestProgress | null }>({ left: null, right: null })
  const loadSides = useCompareStore((s) => s.loadSides)
  const setPendingImages = useCompareStore((s) => s.setPendingImages)

  useEffect(() => () => {
    if (progressTimer.current !== null) window.clearTimeout(progressTimer.current)
  }, [])

  const reportProgress = useCallback((side: Side, update: ManifestProgress) => {
    stagedProgress.current[side] = update
    if (progressTimer.current !== null) return
    progressTimer.current = window.setTimeout(() => {
      progressTimer.current = null
      setProgress({ ...stagedProgress.current })
    }, 100)
  }, [])

  const ingest = async (side: Side, work: (report: (progress: ManifestProgress) => void) => Promise<DirManifest>) => {
    const seq = ++token.current[side]
    setBusy((current) => ({ ...current, [side]: true }))
    stagedProgress.current[side] = null
    setProgress((current) => ({ ...current, [side]: null }))
    try {
      const manifest = await work((update) => reportProgress(side, update))
      if (token.current[side] !== seq) return
      if (side === 'left') setLeft(manifest)
      else setRight(manifest)
    } catch (error) {
      if (token.current[side] !== seq) return
      const message = error instanceof Error && error.message === 'too-many-files'
        ? t('tools.compare.dir.too_many')
        : error instanceof Error && error.message === 'too-much-data'
          ? t('tools.compare.dir.too_large')
          : t('tools.compare.dir.read_failed')
      useUi.getState().toast({ title: message, tone: 'danger' })
    } finally {
      if (token.current[side] === seq) {
        setBusy((current) => ({ ...current, [side]: false }))
        stagedProgress.current[side] = null
        setProgress((current) => ({ ...current, [side]: null }))
      }
    }
  }

  const pick = (side: Side, files: FileList | null) => {
    if (!files || !files.length) return
    const list = Array.from(files)
    const root = list[0]?.webkitRelativePath?.split('/')[0] ?? list[0]?.name ?? 'folder'
    void ingest(side, (report) => manifestFromFiles(list, root, report))
  }

  const drop = (side: Side, event: DragEvent) => {
    event.preventDefault()
    const items = Array.from(event.dataTransfer.items ?? [])
    const entry = items.map((item) => item.webkitGetAsEntry()).find((candidate) => candidate?.isDirectory)
    if (entry) {
      void ingest(side, (report) => manifestFromEntry(entry, report))
      return
    }
    const files = event.dataTransfer.files
    if (files?.length) void ingest(side, (report) => manifestFromFiles(Array.from(files), files[0]?.name ?? 'folder', report))
  }

  // The comparison is derived from both manifests, not from whichever one the event handler last saw:
  // two `setInputFiles` calls can land before React re-renders, and a closure would then compare one
  // new manifest against a stale one.
  useEffect(() => {
    if (!left || !right) {
      setResult(null)
      return
    }
    const compared = compareDirectories(left, right)
    setResult(compared)
    setExpanded(new Set(compared.tree.filter((node) => !node.isFile).slice(0, 3).map((node) => node.path)))
  }, [left, right])

  const visibleRows = useMemo(() => {
    if (!result) return []
    return flattenVisible(filterTree(result.tree, filter, hideSame), expanded)
  }, [result, filter, hideSame, expanded])

  useEffect(() => {
    if (!visibleRows.length) {
      setFocusedPath(null)
      return
    }
    if (!focusedPath || !visibleRows.some((row) => row.node.path === focusedPath)) {
      setFocusedPath(visibleRows[0]!.node.path)
    }
  }, [visibleRows, focusedPath])

  const focusRow = useCallback((path: string) => {
    setFocusedPath(path)
    rowRefs.current.get(path)?.focus()
  }, [])

  const toggle = useCallback((path: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const openFile = useCallback(async (node: DirTreeNode) => {
    if (!left || !right || node.isFile === false) return
    const leftFile = fileMapFor(left).get(node.path) ?? null
    const rightFile = fileMapFor(right).get(node.path) ?? null
    const probe = leftFile ?? rightFile
    if (!probe) {
      useUi.getState().toast({ title: t('tools.compare.dir.cannot_preview'), tone: 'default' })
      return
    }
    const isImage = (file: File | null) => Boolean(file && (file.type.startsWith('image/') || isImageName(file.name)))
    if (isImage(leftFile) || isImage(rightFile)) {
      setPendingImages({ left: leftFile, right: rightFile })
      onOpenImage?.()
      return
    }
    if (!looksLikeText(probe.name)) {
      useUi.getState().toast({ title: t('tools.compare.dir.cannot_preview'), tone: 'default' })
      return
    }
    if ((leftFile?.size ?? 0) > TEXT_LIMITS.maxBytes || (rightFile?.size ?? 0) > TEXT_LIMITS.maxBytes) {
      useUi.getState().toast({ title: t('tools.compare.text.file_too_large'), tone: 'danger' })
      return
    }
    try {
      const decodeOne = async (file: File | null) => {
        if (!file) return { text: '', name: '', bytes: 0, encoding: null, loaded: false }
        const inspection = await inspectTextFile(file)
        if (inspection.binary || !inspection.encoding) throw new Error('not-text')
        const decoded = await decodeFile(file, inspection.encoding)
        return { text: decoded.text, name: file.name, bytes: decoded.bytes, encoding: decoded.encoding, loaded: true }
      }
      const [leftSide, rightSide] = await Promise.all([decodeOne(leftFile), decodeOne(rightFile)])
      loadSides(leftSide, rightSide, undefined, 'text')
      onOpenText?.()
    } catch {
      useUi.getState().toast({ title: t('tools.compare.dir.cannot_preview'), tone: 'danger' })
    }
  }, [left, right, loadSides, setPendingImages, onOpenImage, onOpenText])

  const onRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: FlatRow, index: number) => {
    const { node, hasChildren } = row
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = visibleRows[Math.min(visibleRows.length - 1, index + 1)]
      if (next) focusRow(next.node.path)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const prev = visibleRows[Math.max(0, index - 1)]
      if (prev) focusRow(prev.node.path)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (hasChildren && !expanded.has(node.path)) toggle(node.path)
      else if (hasChildren) {
        const child = visibleRows[index + 1]
        if (child) focusRow(child.node.path)
      }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (hasChildren && expanded.has(node.path)) toggle(node.path)
      else {
        const parentPath = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : ''
        if (parentPath) focusRow(parentPath)
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (node.isFile) void openFile(node)
      else if (hasChildren) toggle(node.path)
    }
  }

  const sumcounts = result?.counts
  useRecordRun({
    kind: 'dir',
    mode: 'directory',
    leftName: left?.root ?? null,
    rightName: right?.root ?? null,
    leftBytes: entryBytes(left),
    rightBytes: entryBytes(right),
    identical: Boolean(sumcounts && sumcounts.different + sumcounts.leftOnly + sumcounts.rightOnly === 0),
    addedLines: sumcounts?.leftOnly ?? 0,
    removedLines: sumcounts?.rightOnly ?? 0,
    changedBlocks: sumcounts?.different ?? 0,
    optionsKey: `${left?.root ?? ''}|${right?.root ?? ''}`,
  }, Boolean(result) && !busy.left && !busy.right)

  const exportReport = () => {
    if (!result) return
    const changedRows = result.rows.filter((row) => row.status !== 'same')
    const lines = [
      `# ${t('tools.compare.dir.title')}`,
      '',
      `- ${t('tools.compare.text.left')}: ${left?.root ?? '—'}`,
      `- ${t('tools.compare.text.right')}: ${right?.root ?? '—'}`,
      `- ${t('tools.compare.dir.same')}: ${result.counts.same}`,
      `- ${t('tools.compare.dir.different')}: ${result.counts.different}`,
      `- ${t('tools.compare.dir.left_only')}: ${result.counts.leftOnly}`,
      `- ${t('tools.compare.dir.right_only')}: ${result.counts.rightOnly}`,
      ...(left?.truncated || right?.truncated ? [`- ${t('tools.compare.dir.truncated')}`] : []),
      ...(left?.skipped?.length || right?.skipped?.length
        ? [`- ${t('tools.compare.dir.skipped_large', { count: (left?.skipped?.length ?? 0) + (right?.skipped?.length ?? 0) })}`]
        : []),
      '',
      markdownFence(changedRows.map((row) => `${row.status.padEnd(11)} ${row.path}`).join('\n')),
    ]
    downloadBlob(
      safeFilename(left?.root || right?.root || '', 'directory-comparison', '.md'),
      lines.join('\n'),
      'text/markdown;charset=utf-8',
    )
  }

  const save = async (name: string) => {
    if (!left || !right || !result) return
    setSaving(true)
    try {
      const leftFile = new File([JSON.stringify(left)], `${left.root}.manifest.json`, { type: 'application/json' })
      const rightFile = new File([JSON.stringify(right)], `${right.root}.manifest.json`, { type: 'application/json' })
      const [leftAsset, rightAsset] = await Promise.all([
        compareApi.uploadAsset('dir', leftFile),
        compareApi.uploadAsset('dir', rightFile),
      ])
      await compareApi.createProject({
        name,
        kind: 'dir',
        left_label: left.root,
        right_label: right.root,
        summary: {
          dirCounts: {
            same: result.counts.same,
            different: result.counts.different,
            leftOnly: result.counts.leftOnly,
            rightOnly: result.counts.rightOnly,
          },
        },
        left_asset_id: leftAsset.id,
        right_asset_id: rightAsset.id,
      })
      useUi.getState().toast({ title: t('tools.compare.save.saved'), tone: 'success' })
      setSaveOpen(false)
    } catch {
      useUi.getState().toast({ title: t('tools.compare.save.failed'), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  const filters: readonly { id: StatusFilter, label: string }[] = [
    { id: 'all', label: t('tools.compare.dir.filter_all') },
    { id: 'same', label: t('tools.compare.dir.same') },
    { id: 'different', label: t('tools.compare.dir.different') },
    { id: 'left_only', label: t('tools.compare.dir.left_only') },
    { id: 'right_only', label: t('tools.compare.dir.right_only') },
  ]

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('tools.compare.dir.title')}</h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.compare.dir.desc')}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={exportReport} disabled={!result}>
            <span className="flex items-center gap-1"><Download size={13} aria-hidden="true" />{t('tools.compare.dir.export')}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSaveOpen(true)} disabled={!result}>
            {t('tools.compare.save.open')}
          </Button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {(['left', 'right'] as const).map((side) => {
          const manifest = side === 'left' ? left : right
          return (
            <section
              key={side}
              aria-label={side === 'left' ? t('tools.compare.text.left') : t('tools.compare.text.right')}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => drop(side, event)}
              className="flex min-h-[110px] flex-col gap-2 rounded-[var(--r-md)] border-2 border-dashed border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                  <FolderTree size={14} aria-hidden="true" />
                  {side === 'left' ? t('tools.compare.text.left') : t('tools.compare.text.right')}
                </h3>
                {busy[side] && <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.dir.scanning')}</span>}
              </div>
              {manifest ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]" title={manifest.root}>{manifest.root}</span>
                    <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('tools.compare.dir.files', { count: manifest.entries.length })}
                    </span>
                  </div>
                  {manifest.truncated && (
                    <p className="text-[length:var(--text-11)] text-[var(--warning)]">{t('tools.compare.dir.truncated')}</p>
                  )}
                  {Boolean(manifest.skipped?.length) && (
                    <p className="text-[length:var(--text-11)] text-[var(--warning)]">
                      {t('tools.compare.dir.skipped_large', { count: manifest.skipped?.length ?? 0 })}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('tools.compare.dir.hint')}</p>
              )}
              <FolderButton side={side} onPick={(files) => pick(side, files)} />
              {busy[side] && progress[side] && (
                <span className="truncate font-mono text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{progress[side]?.label}</span>
              )}
            </section>
          )
        })}
      </div>

      {result ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <CountPill label={t('tools.compare.dir.same')} value={result.counts.same} tone="neutral" />
            <CountPill label={t('tools.compare.dir.different')} value={result.counts.different} tone="warning" />
            <CountPill label={t('tools.compare.dir.left_only')} value={result.counts.leftOnly} tone="accent" />
            <CountPill label={t('tools.compare.dir.right_only')} value={result.counts.rightOnly} tone="accent" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div role="group" aria-label={t('tools.compare.dir.filter_label')} className="flex flex-wrap items-center gap-1">
              {filters.map((entry) => (
                <Button
                  key={entry.id}
                  size="sm"
                  variant={filter === entry.id ? 'secondary' : 'ghost'}
                  aria-pressed={filter === entry.id}
                  onClick={() => setFilter(entry.id)}
                >
                  {entry.label}
                </Button>
              ))}
            </div>
            <Button size="sm" variant="ghost" aria-pressed={hideSame} onClick={() => setHideSame((value) => !value)}>
              {t('tools.compare.dir.hide_same')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set(collectFolderPaths(filterTree(result.tree, filter, hideSame))))}>
              {t('tools.compare.dir.expand_all')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExpanded(new Set())}>
              {t('tools.compare.dir.collapse_all')}
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            <div className="grid grid-cols-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] text-[length:var(--text-11)] font-semibold text-[var(--text-secondary)]">
              <span className="truncate border-r border-[var(--border-subtle)] px-3 py-1.5">{left?.root ?? t('tools.compare.text.left')}</span>
              <span className="truncate px-3 py-1.5">{right?.root ?? t('tools.compare.text.right')}</span>
            </div>
            <div className="max-h-[52vh] overflow-auto" role="tree" aria-label={t('tools.compare.dir.title')}>
              {visibleRows.map((row, index) => (
                <TreeRow
                  key={`${row.node.path}:${index}`}
                  row={row}
                  index={index}
                  rowCount={visibleRows.length}
                  open={expanded.has(row.node.path)}
                  focused={focusedPath === row.node.path}
                  registerRef={(element) => {
                    if (element) rowRefs.current.set(row.node.path, element)
                    else rowRefs.current.delete(row.node.path)
                  }}
                  onFocus={() => setFocusedPath(row.node.path)}
                  onToggle={() => toggle(row.node.path)}
                  onOpen={() => void openFile(row.node)}
                  onKeyDown={(event) => onRowKeyDown(event, row, index)}
                />
              ))}
            </div>
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('tools.compare.dir.legend')}</p>
        </>
      ) : (
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
          <Empty art="folder" compact title={t('tools.compare.dir.need_both')} description={t('tools.compare.dir.need_both_desc')} />
        </div>
      )}

      <SaveDialog
        open={saveOpen}
        defaultName={left && right ? `${left.root} ↔ ${right.root}` : t('tools.compare.save.default_name')}
        busy={saving}
        onClose={() => setSaveOpen(false)}
        onSave={(name) => void save(name)}
      />
    </div>
  )
}

function FolderButton({ side, onPick }: { side: Side; onPick: (files: FileList | null) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const id = `compare-folder-${side}`
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => inputRef.current?.click()}>
        <span className="flex items-center gap-1"><FolderOpen size={13} aria-hidden="true" />{t('tools.compare.dir.pick')}</span>
      </Button>
      <input
        ref={inputRef}
        id={id}
        type="file"
        className="hidden"
        aria-label={t('tools.compare.dir.pick')}
        multiple
        // The directory picker is the browser's own; the appearance is the button above, not the input.
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          onPick(event.target.files)
          event.target.value = ''
        }}
      />
    </>
  )
}

function CountPill({ label, value, tone }: { label: string; value: number; tone: 'neutral' | 'warning' | 'accent' }) {
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 text-[length:var(--text-11)] tabular-nums',
        tone === 'neutral' && 'border-[var(--border-subtle)] text-[var(--text-secondary)]',
        tone === 'warning' && 'border-[var(--warning)]/40 text-[var(--warning)]',
        tone === 'accent' && 'border-[var(--accent)]/40 text-[var(--accent)]',
      )}
    >
      {label} {value}
    </span>
  )
}

function TreeRow({
  row,
  index,
  rowCount,
  open,
  focused,
  registerRef,
  onFocus,
  onToggle,
  onOpen,
  onKeyDown,
}: {
  row: FlatRow
  index: number
  rowCount: number
  open: boolean
  focused: boolean
  registerRef: (element: HTMLDivElement | null) => void
  onFocus: () => void
  onToggle: () => void
  onOpen: () => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}) {
  const { node, depth, hasChildren } = row
  const presentLeft = node.status !== 'right_only'
  const presentRight = node.status !== 'left_only'
  const tone = node.isFile ? STATUS_STYLE[node.status] : node.status === 'same' ? 'text-[var(--text-primary)]' : STATUS_STYLE[node.status]
  const counts = `${t('tools.compare.dir.same')} ${node.counts.same} · ${t('tools.compare.dir.different')} ${node.counts.different} · ${t('tools.compare.dir.left_only')} ${node.counts.leftOnly} · ${t('tools.compare.dir.right_only')} ${node.counts.rightOnly}`
  return (
    <div
      ref={registerRef}
      role="treeitem"
      aria-expanded={node.isFile ? undefined : open}
      aria-level={depth + 1}
      aria-setsize={rowCount}
      aria-posinset={index + 1}
      aria-selected={focused}
      tabIndex={focused ? 0 : -1}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onClick={() => {
        if (node.isFile) onOpen()
        else if (hasChildren) onToggle()
      }}
      className={cn(
        'grid grid-cols-2 cursor-pointer border-b border-[var(--border-subtle)]/60 text-[length:var(--text-12)]',
        node.status !== 'same' && 'bg-[var(--bg-hover)]/40',
        focused && 'outline outline-1 -outline-offset-1 outline-[var(--accent)]',
      )}
    >
      <div className="flex min-w-0 items-center gap-1 border-r border-[var(--border-subtle)] px-2 py-1" style={{ paddingLeft: treeIndent(depth) }}>
        {node.isFile ? <span aria-hidden="true" className="w-3 shrink-0" /> : (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? t('tools.compare.dir.collapse') : t('tools.compare.dir.expand')}
            onClick={(event) => {
              event.stopPropagation()
              onToggle()
            }}
            className="shrink-0 rounded-[var(--r-xs)] p-0.5 hover:bg-[var(--bg-hover)]"
          >
            <ChevronRight size={12} className={cn('transition-transform', open && 'rotate-90')} aria-hidden="true" />
          </button>
        )}
        {presentLeft ? (
          <span className={cn('truncate font-mono', tone)} title={node.path}>{node.name}</span>
        ) : <span className="text-[var(--text-quaternary)]">—</span>}
        {!node.isFile && (
          <span className="ml-auto shrink-0 truncate pl-2 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]" title={counts}>
            {counts}
          </span>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1 px-2 py-1" style={{ paddingLeft: treeIndent(depth) }}>
        <span aria-hidden="true" className="w-3 shrink-0" />
        {presentRight ? (
          <span className={cn('truncate font-mono', tone)} title={node.path}>{node.name}</span>
        ) : <span className="text-[var(--text-quaternary)]">—</span>}
      </div>
    </div>
  )
}