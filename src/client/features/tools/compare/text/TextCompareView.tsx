/**
 * The text comparison screen.
 *
 * Two sources go in — typed, dropped or pasted — and the answer comes out twice: as the aligned
 * editors the merge view draws, and as the counts and patch the reader can copy. Above the size
 * threshold the editors are replaced by the windowed row list, because the merge view renders the
 * whole document and a hundred thousand lines of it would stop the tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Copy, Download, FileDown, Keyboard, Save, Shuffle, SlidersHorizontal, WrapText } from 'lucide-react'
import type { TextEncoding } from '@shared/tools/compare/encoding'
import { formatUnifiedPatch, hunkFirstChangedRowIndex } from '@shared/tools/compare/engine'
import { TEXT_LIMITS, type TextViewMode } from '@shared/tools/compare/types'
import { Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { Tabs } from '../../../../components/tabs'
import { Tooltip } from '../../../../components/overlay'
import { Empty } from '../../../../components/feedback'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { compareApi } from '../api'
import { useCompareStore, type CompareSide } from '../store'
import { OptionsPanel } from './OptionsPanel'
import { TextSideCard } from './TextSideCard'
import { DiffMap } from './DiffMap'
import { StatsBar } from '../components/StatsBar'
import { SaveDialog } from '../components/SaveDialog'
import { MergeHost, type MergeHostHandle } from '../lib/MergeHost'
import { VirtualDiffView, type VirtualDiffViewHandle } from '../lib/VirtualDiffView'
import { decodeFile, UnreadableTextError } from '../lib/files'
import { applyHunkToSide } from '../lib/hunk-apply'
import { downloadBlob, markdownFence, safeFilename } from '../lib/download'
import { useTextDiff } from '../lib/use-text-diff'
import { useRecordRun } from '../lib/use-record-run'
import { useNarrow } from '../lib/use-narrow'
import { useDebouncedValue } from '../lib/use-debounced'
import { LANGUAGE_CHOICES } from '../lib/languages'

const LARGE_COMPARISON = 1_500_000
const SIDE_ERRORS = ['unknown-encoding', 'binary', 'too-large', 'decode-failed'] as const
type SideError = (typeof SIDE_ERRORS)[number] | null

function exceedsTextLimit(text: string): boolean {
  // Most pasted text is well under a quarter of the byte cap per character; only then pay for an encode.
  if (text.length <= TEXT_LIMITS.maxBytes / 3) return false
  return new TextEncoder().encode(text).length > TEXT_LIMITS.maxBytes
}

export function TextCompareView({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const left = useCompareStore((s) => s.left)
  const right = useCompareStore((s) => s.right)
  const options = useCompareStore((s) => s.options)
  const mode = useCompareStore((s) => s.mode)
  const collapseUnchanged = useCompareStore((s) => s.collapseUnchanged)
  const wrapLines = useCompareStore((s) => s.wrapLines)
  const language = useCompareStore((s) => s.language)
  const setSide = useCompareStore((s) => s.setSide)
  const swapSides = useCompareStore((s) => s.swapSides)
  const resetSides = useCompareStore((s) => s.resetSides)
  const setOptions = useCompareStore((s) => s.setOptions)
  const resetOptions = useCompareStore((s) => s.resetOptions)
  const setMode = useCompareStore((s) => s.setMode)
  const setCollapseUnchanged = useCompareStore((s) => s.setCollapseUnchanged)
  const setWrapLines = useCompareStore((s) => s.setWrapLines)
  const setLanguage = useCompareStore((s) => s.setLanguage)

  const narrow = useNarrow()
  const effectiveMode: TextViewMode = narrow ? 'inline' : mode
  const [showOptions, setShowOptions] = useState(false)
  const [showInputs, setShowInputs] = useState(true)
  const [hunkIndex, setHunkIndex] = useState(0)
  const [scrolledHunk, setScrolledHunk] = useState(-1)
  const [saving, setSaving] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [busy, setBusy] = useState({ left: false, right: false })
  const [progress, setProgress] = useState<{ left: string | null, right: string | null }>({ left: null, right: null })
  const [errors, setErrors] = useState<{ left: SideError, right: SideError }>({ left: null, right: null })
  const pendingFiles = useRef<{ left: File | null, right: File | null }>({ left: null, right: null })
  const decodeSeq = useRef({ left: 0, right: 0 })
  const hostRef = useRef<MergeHostHandle>(null)
  const virtualRef = useRef<VirtualDiffViewHandle>(null)

  const settledLeft = useDebouncedValue(left.text, 350)
  const settledRight = useDebouncedValue(right.text, 350)
  const diffState = useTextDiff(settledLeft, settledRight, options)
  const diff = diffState.diff
  const bothPresent = left.loaded && right.loaded
  const large = settledLeft.length + settledRight.length > LARGE_COMPARISON || (diff?.rows.length ?? 0) > 40_000
  const stale = diffState.pending || left.text !== settledLeft || right.text !== settledRight

  useEffect(() => {
    setHunkIndex(0)
    setScrolledHunk(-1)
  }, [diff])

  const optionsKey = [
    options.ignoreWhitespace ? 1 : 0,
    options.ignoreCase ? 1 : 0,
    options.ignoreLineEndings ? 1 : 0,
    options.ignoreRegex,
    options.leftRange ? `${options.leftRange.from}-${options.leftRange.to}` : '',
    options.rightRange ? `${options.rightRange.from}-${options.rightRange.to}` : '',
  ].join(':')

  useRecordRun({
    kind: 'text',
    mode: effectiveMode,
    leftName: left.name || null,
    rightName: right.name || null,
    leftBytes: left.bytes,
    rightBytes: right.bytes,
    identical: (diff?.hunks.length ?? 1) === 0,
    addedLines: diff?.stats.added ?? 0,
    removedLines: diff?.stats.removed ?? 0,
    changedBlocks: diff?.stats.changedBlocks ?? 0,
    optionsKey,
  }, Boolean(diff) && bothPresent && !diffState.pending)

  const decode = useCallback(async (side: 'left' | 'right', file: File, encoding?: TextEncoding) => {
    const token = ++decodeSeq.current[side]
    setBusy((current) => ({ ...current, [side]: true }))
    setProgress((current) => ({ ...current, [side]: null }))
    setErrors((current) => ({ ...current, [side]: null }))
    try {
      if (file.size > TEXT_LIMITS.maxBytes) throw new UnreadableTextError('too-large')
      const decoded = await decodeFile(file, encoding ?? null, (loaded, total) => {
        if (decodeSeq.current[side] !== token) return
        setProgress((current) => ({ ...current, [side]: `${Math.round((loaded / Math.max(1, total)) * 100)}%` }))
      })
      if (decodeSeq.current[side] !== token) return
      setSide(side, { text: decoded.text, name: file.name, bytes: decoded.bytes, encoding: decoded.encoding, loaded: true })
      pendingFiles.current[side] = null
    } catch (error) {
      if (decodeSeq.current[side] !== token) return
      const reason = error instanceof UnreadableTextError ? error.message : 'decode-failed'
      const code = (SIDE_ERRORS as readonly string[]).includes(reason) ? reason as SideError : 'decode-failed'
      setErrors((current) => ({ ...current, [side]: code }))
      // Both "cannot guess" and "looks binary" can be resolved by the reader naming the decoder.
      if (code === 'unknown-encoding' || code === 'binary') pendingFiles.current[side] = file
    } finally {
      if (decodeSeq.current[side] === token) {
        setBusy((current) => ({ ...current, [side]: false }))
        setProgress((current) => ({ ...current, [side]: null }))
      }
    }
  }, [setSide])

  const pickEncoding = useCallback((side: 'left' | 'right', encoding: TextEncoding) => {
    const file = pendingFiles.current[side]
    if (file) void decode(side, file, encoding)
  }, [decode])

  const editSide = useCallback((side: 'left' | 'right', text: string) => {
    const current = side === 'left' ? left : right
    if (exceedsTextLimit(text)) {
      useUi.getState().toast({ title: t('tools.compare.text.too_large_paste'), tone: 'danger' })
      return
    }
    setSide(side, { ...current, text, loaded: true })
  }, [left, right, setSide])

  const clearSide = useCallback((side: 'left' | 'right') => {
    decodeSeq.current[side] += 1
    pendingFiles.current[side] = null
    setErrors((current) => ({ ...current, [side]: null }))
    setBusy((current) => ({ ...current, [side]: false }))
    // Clearing a side leaves an empty document that is still loaded, so the other side can be compared
    // against it (every line added or removed) instead of falling back to the empty welcome state.
    const empty: CompareSide = { text: '', name: '', bytes: 0, encoding: null, loaded: true }
    setSide(side, empty)
  }, [setSide])

  const buildPatch = useCallback(() => {
    if (!diff) return ''
    return formatUnifiedPatch(diff, left.name || 'left', right.name || 'right')
  }, [diff, left.name, right.name])

  const goToHunk = useCallback((next: number) => {
    if (!diff?.hunks.length) return
    const total = diff.hunks.length
    const clamped = ((next % total) + total) % total
    setHunkIndex(clamped)
    setScrolledHunk(clamped)
    if (large) {
      const row = hunkFirstChangedRowIndex(diff, clamped)
      if (row !== null) virtualRef.current?.jumpToRow(row)
    } else {
      hostRef.current?.jumpToHunk(clamped, 1)
    }
  }, [diff, large])

  const jump = useCallback((direction: 1 | -1) => {
    const total = diff?.hunks.length ?? 0
    if (!total) return
    goToHunk(hunkIndex + direction)
  }, [diff, hunkIndex, goToHunk])

  const largeFocusRow = useMemo(() => {
    if (!diff || scrolledHunk < 0) return null
    return hunkFirstChangedRowIndex(diff, scrolledHunk)
  }, [diff, scrolledHunk])

  const applyHunk = (direction: 'left-to-right' | 'right-to-left') => {
    if (!diff) return
    const targetSide = direction === 'left-to-right' ? 'right' : 'left'
    const target = targetSide === 'left' ? left : right
    const nextText = applyHunkToSide(diff, hunkIndex, target.text, direction, options.ignoreLineEndings)
    if (nextText === null) return
    setSide(targetSide, { ...target, text: nextText, loaded: true })
  }

  const copyPatch = async () => {
    try {
      await navigator.clipboard.writeText(buildPatch())
      useUi.getState().toast({ title: t('tools.compare.export.copied'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.compare.export.copy_failed'), tone: 'danger' })
    }
  }

  const exportReport = () => {
    if (!diff) return
    const patchText = buildPatch()
    const lines = [
      `# ${t('tools.compare.report.title')}`,
      '',
      `- ${t('tools.compare.text.left')}: ${left.name || '—'}`,
      `- ${t('tools.compare.text.right')}: ${right.name || '—'}`,
      `- ${t('tools.compare.stats.added')}: ${diff.stats.added}`,
      `- ${t('tools.compare.stats.removed')}: ${diff.stats.removed}`,
      `- ${t('tools.compare.stats.changed')}: ${diff.stats.changed}`,
      `- ${t('tools.compare.stats.blocks')}: ${diff.stats.changedBlocks}`,
      `- ${t('tools.compare.stats.unchanged')}: ${diff.stats.same}`,
      '',
      markdownFence(patchText || t('tools.compare.text.identical'), 'diff'),
    ]
    downloadBlob(safeFilename(left.name || right.name, 'comparison', '.md'), lines.join('\n'), 'text/markdown;charset=utf-8')
  }

  const save = async (name: string) => {
    if (!diff) return
    setSaving(true)
    try {
      const leftFile = new File([left.text], left.name || 'left.txt', { type: 'text/plain' })
      const rightFile = new File([right.text], right.name || 'right.txt', { type: 'text/plain' })
      // The File was built from a JS string, which is UTF-8 bytes; the original decoding no longer applies.
      const [leftAsset, rightAsset] = await Promise.all([
        compareApi.uploadAsset('text', leftFile, 'utf-8'),
        compareApi.uploadAsset('text', rightFile, 'utf-8'),
      ])
      await compareApi.createProject({
        name,
        kind: 'text',
        left_label: left.name || null,
        right_label: right.name || null,
        options,
        summary: {
          added: diff.stats.added,
          removed: diff.stats.removed,
          changed: diff.stats.changed,
          changedBlocks: diff.stats.changedBlocks,
          same: diff.stats.same,
          leftLines: diff.leftLines.length,
          rightLines: diff.rightLines.length,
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

  const tabs = [
    ...(narrow ? [] : [{ id: 'side_by_side' as TextViewMode, label: t('tools.compare.view.side_by_side') }]),
    { id: 'inline' as TextViewMode, label: t('tools.compare.view.inline') },
  ]

  const currentHunk = diff?.hunks[hunkIndex]

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4"
      onKeyDown={(event) => {
        if (event.key === 'F7') {
          event.preventDefault()
          jump(-1)
        } else if (event.key === 'F8') {
          event.preventDefault()
          jump(1)
        } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'D' || event.key === 'd')) {
          event.preventDefault()
          if (large) {
            virtualRef.current?.selectAllDiffs()
            useUi.getState().toast({ title: t('tools.compare.text.selected_all'), tone: 'success' })
          } else {
            const result = hostRef.current?.selectAllDiffs()
            if (result?.truncated) useUi.getState().toast({ title: t('tools.compare.text.selected_truncated'), tone: 'warning' })
            else if (result?.selected) useUi.getState().toast({ title: t('tools.compare.text.selected_all'), tone: 'success' })
          }
        } else if (event.altKey && (event.key === 'n' || event.key === 'N')) {
          event.preventDefault()
          setCollapseUnchanged(!collapseUnchanged)
        }
      }}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('tools.compare.text.title')}</h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.compare.text.desc')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={swapSides} disabled={!left.text && !right.text}>
            <span className="flex items-center gap-1"><Shuffle size={13} aria-hidden="true" />{t('tools.compare.text.swap')}</span>
          </Button>
          <Tooltip label={t('tools.compare.shortcuts.title')}>
            <IconButton size="sm" label={t('tools.compare.shortcuts.title')} onClick={onShowShortcuts}>
              <Keyboard size={14} />
            </IconButton>
          </Tooltip>
          <Button size="sm" variant="ghost" onClick={() => setShowOptions((open) => !open)} aria-expanded={showOptions}>
            <span className="flex items-center gap-1"><SlidersHorizontal size={13} aria-hidden="true" />{t('tools.compare.option.title')}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSaveOpen(true)} disabled={!diff || !bothPresent || stale}>
            <span className="flex items-center gap-1"><Save size={13} aria-hidden="true" />{t('tools.compare.save.open')}</span>
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs label={t('tools.compare.view.label')} value={effectiveMode} onChange={setMode} items={tabs} />
          <span className="h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
          <SelectMenu
            label={t('tools.compare.language.label')}
            value={language}
            options={LANGUAGE_CHOICES.map((choice) => ({ value: choice.id, label: t(choice.labelKey) }))}
            onChange={(value) => setLanguage(value)}
            size="sm"
            width={190}
          />
          {effectiveMode === 'side_by_side' && (
            <Button size="sm" variant="ghost" onClick={() => setCollapseUnchanged(!collapseUnchanged)} aria-pressed={collapseUnchanged}>
              {collapseUnchanged ? t('tools.compare.option.fold_on') : t('tools.compare.option.fold_off')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setWrapLines(!wrapLines)} aria-pressed={wrapLines}>
            <span className="flex items-center gap-1"><WrapText size={13} aria-hidden="true" />{wrapLines ? t('tools.compare.text.wrap_on') : t('tools.compare.text.wrap_off')}</span>
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setShowInputs((open) => !open)} aria-expanded={showInputs}>
            <span className="flex items-center gap-1">
              {showInputs ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
              {t('tools.compare.text.inputs')}
            </span>
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => jump(-1)} disabled={!diff?.hunks.length} aria-label={t('tools.compare.nav.prev')}>
            <span className="flex items-center gap-1"><ChevronUp size={13} aria-hidden="true" />{'F7'}</span>
          </Button>
          <span data-testid="compare-hunk-position" className="min-w-[56px] text-center font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {diff?.hunks.length ? `${hunkIndex + 1} / ${diff.hunks.length}` : '0 / 0'}
          </span>
          <Button size="sm" variant="ghost" onClick={() => jump(1)} disabled={!diff?.hunks.length} aria-label={t('tools.compare.nav.next')}>
            <span className="flex items-center gap-1"><ChevronDown size={13} aria-hidden="true" />{'F8'}</span>
          </Button>
        </div>
      </div>

      {showOptions && <OptionsPanel options={options} onChange={setOptions} onReset={resetOptions} />}

      {showInputs && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <TextSideCard
            side={left}
            label={t('tools.compare.text.left')}
            placeholder={t('tools.compare.text.placeholder')}
            onChange={(text) => editSide('left', text)}
            onFile={(file) => void decode('left', file)}
            onClear={() => clearSide('left')}
            busy={busy.left}
            error={errors.left}
            onPickEncoding={(encoding) => pickEncoding('left', encoding)}
            progress={busy.left ? progress.left : null}
          />
          <TextSideCard
            side={right}
            label={t('tools.compare.text.right')}
            placeholder={t('tools.compare.text.placeholder')}
            onChange={(text) => editSide('right', text)}
            onFile={(file) => void decode('right', file)}
            onClear={() => clearSide('right')}
            busy={busy.right}
            error={errors.right}
            onPickEncoding={(encoding) => pickEncoding('right', encoding)}
            progress={busy.right ? progress.right : null}
          />
        </div>
      )}

      {!bothPresent ? (
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
          <Empty
            art="select"
            compact
            title={t('tools.compare.text.need_both')}
            description={t('tools.compare.text.need_both_desc')}
            action={<Button size="sm" variant="secondary" onClick={resetSides}>{t('tools.compare.text.reset')}</Button>}
          />
        </div>
      ) : diffState.pending ? (
        <div role="status" aria-live="polite" className="flex flex-1 items-center justify-center rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-8 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.compare.text.computing')}
        </div>
      ) : diffState.error ? (
        <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-[length:var(--text-12)] text-[var(--danger)]">
          {diffState.error}
        </div>
      ) : diff ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatsBar stats={diff.stats} identical={diff.hunks.length === 0} />
            <div className="flex flex-wrap items-center gap-1.5">
              {large && <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.text.large_mode')}</span>}
              <Button size="sm" variant="ghost" onClick={() => void copyPatch()} disabled={!diff.hunks.length}>
                <span className="flex items-center gap-1"><Copy size={13} aria-hidden="true" />{t('tools.compare.export.copy_patch')}</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => downloadBlob(safeFilename(left.name || right.name, 'comparison', '.patch'), buildPatch(), 'text/x-patch;charset=utf-8')} disabled={!diff.hunks.length}>
                <span className="flex items-center gap-1"><Download size={13} aria-hidden="true" />{t('tools.compare.export.download_patch')}</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={exportReport}>
                <span className="flex items-center gap-1"><FileDown size={13} aria-hidden="true" />{t('tools.compare.export.report')}</span>
              </Button>
            </div>
          </div>
          {diff.coarse && (
            <p className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2 py-1 text-[length:var(--text-11)] text-[var(--warning)]">
              {t('tools.compare.text.coarse')}
            </p>
          )}
          {diff.hunks.length > 0 && (
            <div className="flex flex-col gap-2">
              <DiffMap diff={diff} hunkIndex={hunkIndex} onSelect={(index) => goToHunk(index)} />
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
                <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
                  {t('tools.compare.text.hunk_summary', { index: String(hunkIndex + 1), total: String(diff.hunks.length) })}
                  {currentHunk && <span className="ml-2 font-mono">{`+${currentHunk.added} −${currentHunk.removed}`}</span>}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => applyHunk('left-to-right')} disabled={stale}>
                    {t('tools.compare.text.apply_left_to_right')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => applyHunk('right-to-left')} disabled={stale}>
                    {t('tools.compare.text.apply_right_to_left')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          <div className="min-h-[320px] flex-1 overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            {large ? (
              <VirtualDiffView
                ref={virtualRef}
                rows={diff.rows}
                label={t('tools.compare.text.title')}
                leftLabel={left.name || t('tools.compare.text.left')}
                rightLabel={right.name || t('tools.compare.text.right')}
                focusIndex={largeFocusRow}
                wrap={wrapLines}
                narrow={narrow}
              />
            ) : (
              <MergeHost
                ref={hostRef}
                left={settledLeft}
                right={settledRight}
                diff={diff}
                options={options}
                mode={effectiveMode}
                collapseUnchanged={collapseUnchanged}
                wrap={wrapLines}
                language={language}
                leftName={left.name}
                rightName={right.name}
                onEditRight={(text) => editSide('right', text)}
              />
            )}
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {t('tools.compare.text.keyboard_hint')}
          </p>
        </>
      ) : null}

      <SaveDialog
        open={saveOpen}
        defaultName={left.name && right.name ? `${left.name} ↔ ${right.name}` : (left.name || right.name || t('tools.compare.save.default_name'))}
        busy={saving}
        onClose={() => setSaveOpen(false)}
        onSave={(name) => void save(name)}
      />
    </div>
  )
}