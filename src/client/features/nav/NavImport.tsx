import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FileJson, FileUp } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { exportBookmarkHtml, parseBookmarkHtml } from '@shared/nav/bookmark'
import { parseCloudNavBackup, type CloudNavParseResult } from '@shared/nav/cloudnav'
import { NavBackupSchema } from '@shared/nav/validation'
import { NAV_LIMITS, NAV_UNCATEGORIZED, type NavBackup } from '@shared/nav/model'
import { Modal, confirm } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { Checkbox } from '../../components/form'
import { t, tCount } from '../../lib/i18n'
import { downloadTextFile } from '../../lib/export-note'
import { cn } from '../../lib/cn'
import { useUi } from '../../store/ui'
import { navApi } from './api'
import { requestTokens, useNavStore } from './nav-store'
import { navErrorMessage, navErrorToast } from './errors'
import { importIdFactory, importSeed } from '@shared/nav/import-id'

const MAX_IMPORT_BYTES = 10 * 1024 * 1024
const MAX_JSON_BYTES = NAV_LIMITS.restoreBytes
const IMPORT_CHUNK = NAV_LIMITS.importLinksPerRequest
const IMPORT_WIDTH = 560
const QR_WIDTH = 360
const QR_SIZE = 220

type ImportStatus = 'idle' | 'reading' | 'importing' | 'done' | 'error'
type JsonStatus = 'idle' | 'reading' | 'importing' | 'done' | 'error'
type JsonPreview =
  | { kind: 'inkstone'; backup: NavBackup }
  | { kind: 'cloudnav'; parsed: CloudNavParseResult }

interface ImportCounts {
  imported: number
  skipped: number
  remapped: number
}

interface ChunkedImportPlan {
  links: Parameters<typeof navApi.importBookmarks>[0]['links']
  categories: Parameters<typeof navApi.importBookmarks>[0]['categories']
  skipExisting: boolean
}

function isBookmarkFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith('.html') || name.endsWith('.htm')
}

function isJsonFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.json')
}

function absoluteUrl(raw: string): string {
  if (!raw || typeof window === 'undefined') return raw
  try {
    return new URL(raw, window.location.origin).href
  } catch {
    // Nothing to resolve against: the panel still shows exactly what it was handed.
    return raw
  }
}

/**
 * Netscape bookmark import and export.
 *
 * Import is chunked so a large file never becomes one oversized request and the progress line stays
 * truthful between chunks; export walks the same format so a file this app writes can be read back by
 * this app or by a browser.
 */
/**
 * Send one parsed tree in `IMPORT_CHUNK` pieces, reporting the running totals as they go.
 *
 * The bookmark file and the CloudNav backup used to carry their own copy of this loop, their own counter
 * pair and their own finish sequence; the two had already drifted in how they seeded `skipped`.
 */
async function runChunkedImport(
  plan: ChunkedImportPlan,
  startOffset: number,
  initialCounts: ImportCounts,
  onProgress: (counts: ImportCounts, nextOffset: number | null) => void,
): Promise<ImportCounts> {
  const counts = { ...initialCounts }
  onProgress(counts, plan.links.length ? startOffset : null)
  if (!plan.links.length) {
    if (plan.categories.length && startOffset === 0) await navApi.importBookmarks({ categories: plan.categories, links: [], skipExisting: plan.skipExisting })
    return counts
  }
  for (let index = startOffset; index < plan.links.length; index += IMPORT_CHUNK) {
    const result = await navApi.importBookmarks({
      categories: index === 0 ? plan.categories : [],
      links: plan.links.slice(index, index + IMPORT_CHUNK),
      skipExisting: plan.skipExisting,
    })
    counts.imported += result.imported
    counts.skipped += result.skipped
    counts.remapped += result.remapped
    const next = index + IMPORT_CHUNK
    onProgress(counts, next < plan.links.length ? next : null)
  }
  return counts
}

export function ImportExportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const links = useNavStore((state) => state.links)
  const categories = useNavStore((state) => state.categories)
  const toast = useUi((state) => state.toast)
  const fileRef = useRef<HTMLInputElement>(null)
  const jsonRef = useRef<HTMLInputElement>(null)
  const [skipExisting, setSkipExisting] = useState(true)
  const [skipExistingJson, setSkipExistingJson] = useState(false)
  const [status, setStatus] = useState<ImportStatus>('idle')
  const [htmlError, setHtmlError] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [counts, setCounts] = useState<ImportCounts>({ imported: 0, skipped: 0, remapped: 0 })
  const [htmlPlan, setHtmlPlan] = useState<ChunkedImportPlan | null>(null)
  const [htmlOffset, setHtmlOffset] = useState(0)
  const [jsonStatus, setJsonStatus] = useState<JsonStatus>('idle')
  const [jsonPreview, setJsonPreview] = useState<JsonPreview | null>(null)
  const [jsonFileName, setJsonFileName] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [jsonCounts, setJsonCounts] = useState<ImportCounts>({ imported: 0, skipped: 0, remapped: 0 })
  const [jsonPlan, setJsonPlan] = useState<ChunkedImportPlan | null>(null)
  const [jsonOffset, setJsonOffset] = useState(0)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (!open) return
    setStatus('idle')
    setHtmlError(null)
    setFileName('')
    setCounts({ imported: 0, skipped: 0, remapped: 0 })
    setHtmlPlan(null)
    setHtmlOffset(0)
    setJsonStatus('idle')
    setJsonPreview(null)
    setJsonFileName('')
    setJsonError(null)
    setJsonCounts({ imported: 0, skipped: 0, remapped: 0 })
    setJsonPlan(null)
    setJsonOffset(0)
    setDragging(false)
    if (fileRef.current) fileRef.current.value = ''
    if (jsonRef.current) jsonRef.current.value = ''
  }, [open])

  const busy = status === 'reading' || status === 'importing' || jsonStatus === 'reading' || jsonStatus === 'importing'
  const lockedCount = useMemo(
    () => categories.filter((category) => category.hasPassword).length,
    [categories],
  )

  async function executeHtmlImport(plan: ChunkedImportPlan, offset: number, initialCounts: ImportCounts): Promise<void> {
    setStatus('importing')
    setHtmlError(null)
    try {
      const result = await runChunkedImport(plan, offset, initialCounts, (nextCounts, nextOffset) => {
        setCounts(nextCounts)
        setHtmlOffset(nextOffset ?? plan.links.length)
      })
      useNavStore.getState().selectCategory(null)
      await useNavStore.getState().load(true)
      const refreshError = useNavStore.getState().error
      if (refreshError) {
        setStatus('error')
        setHtmlError(navErrorMessage(new Error(refreshError)))
        return
      }
      setStatus('done')
      setHtmlPlan(null)
      toast({
        title: t('nav.import.done'),
        description: result.remapped > 0
          ? `${t('nav.import.progress', { imported: result.imported, skipped: result.skipped })} · ${t('nav.import.remapped', { remapped: result.remapped })}`
          : t('nav.import.progress', { imported: result.imported, skipped: result.skipped }),
        tone: 'success',
      })
    } catch (error) {
      setStatus('error')
      setHtmlError(navErrorMessage(error))
      toast({ ...navErrorToast(error), tone: 'danger' })
      await useNavStore.getState().load(true)
    }
  }

  async function importFile(file: File): Promise<void> {
    if (!isBookmarkFile(file)) {
      toast({ title: t('nav.error.bad_request'), tone: 'danger' })
      return
    }
    if (file.size > MAX_IMPORT_BYTES) {
      toast({ title: t('nav.error.too_large'), tone: 'danger' })
      return
    }
    setFileName(file.name)
    setHtmlError(null)
    setHtmlPlan(null)
    setHtmlOffset(0)
    setCounts({ imported: 0, skipped: 0, remapped: 0 })
    setStatus('reading')
    let text: string
    try {
      text = await file.text()
    } catch (error) {
      setStatus('error')
      setHtmlError(navErrorMessage(error))
      toast({ ...navErrorToast(error), tone: 'danger' })
      return
    }
    let parsed: ReturnType<typeof parseBookmarkHtml>
    try {
      const seed = await importSeed(text)
      parsed = parseBookmarkHtml(text, {
        uncategorizedName: NAV_UNCATEGORIZED,
        newId: importIdFactory(seed),
        now: file.lastModified || Date.now(),
      })
    } catch (error) {
      setStatus('error')
      setHtmlError(navErrorMessage(error))
      toast({ ...navErrorToast(error), tone: 'danger' })
      return
    }
    if (!parsed.links.length && !parsed.categories.length) {
      setStatus('done')
      setCounts({ imported: 0, skipped: parsed.skipped, remapped: 0 })
      toast({
        title: t('nav.import.progress', { imported: 0, skipped: parsed.skipped }),
        tone: 'warning',
      })
      return
    }
    const plan: ChunkedImportPlan = {
      links: parsed.links,
      categories: parsed.categories,
      skipExisting,
    }
    const initialCounts = { imported: 0, skipped: parsed.skipped, remapped: 0 }
    setHtmlPlan(plan)
    setHtmlOffset(0)
    setCounts(initialCounts)
    await executeHtmlImport(plan, 0, initialCounts)
  }

  function resetJson(): void {
    setJsonStatus('idle')
    setJsonPreview(null)
    setJsonFileName('')
    setJsonError(null)
    setJsonCounts({ imported: 0, skipped: 0, remapped: 0 })
    setJsonPlan(null)
    setJsonOffset(0)
    if (jsonRef.current) jsonRef.current.value = ''
  }

  async function previewJson(file: File): Promise<void> {
    if (busy) return
    if (file.size > MAX_JSON_BYTES) {
      toast({ title: t('nav.error.too_large'), tone: 'danger' })
      return
    }
    setJsonStatus('reading')
    setJsonPreview(null)
    setJsonFileName(file.name)
    setJsonError(null)
    setJsonPlan(null)
    setJsonOffset(0)
    setJsonCounts({ imported: 0, skipped: 0, remapped: 0 })
    let raw: unknown
    let text = ''
    try {
      text = await file.text()
      raw = JSON.parse(text)
    } catch {
      setJsonStatus('error')
      setJsonError(t('nav.json.invalid'))
      return
    }
    const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
    if (record?.format === 'inkstone-nav-backup') {
      const parsed = NavBackupSchema.safeParse(record)
      if (!parsed.success) {
        setJsonStatus('error')
        setJsonError(t('nav.json.invalid'))
        return
      }
      setJsonPreview({ kind: 'inkstone', backup: parsed.data as NavBackup })
      setJsonStatus('idle')
      return
    }
    if (record && record.format === undefined && Array.isArray(record.categories) && Array.isArray(record.links)) {
      try {
        setJsonPreview({
          kind: 'cloudnav',
          parsed: parseCloudNavBackup(record, {
            uncategorizedName: NAV_UNCATEGORIZED,
            newId: importIdFactory(await importSeed(text)),
            now: file.lastModified || Date.now(),
          }),
        })
        setJsonStatus('idle')
      } catch {
        setJsonStatus('error')
        setJsonError(t('nav.json.invalid'))
      }
      return
    }
    setJsonStatus('error')
    setJsonError(t('nav.json.invalid'))
  }

  async function exportJson(): Promise<void> {
    setJsonStatus('reading')
    setJsonError(null)
    try {
      const backup = await navApi.exportBackup(requestTokens(useNavStore.getState().unlocks))
      const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '-')
      downloadTextFile(`inkstone-nav-backup-${stamp}.json`, JSON.stringify(backup, null, 2), 'application/json;charset=utf-8')
      setJsonStatus('idle')
      toast({ title: t('nav.export.done'), tone: 'success' })
    } catch (error) {
      setJsonStatus('error')
      setJsonError(navErrorMessage(error))
    }
  }

  async function restoreInkstone(backup: NavBackup): Promise<void> {
    const confirmed = await confirm({
      title: t('nav.json.replace_confirm'),
      description: t('nav.json.replace_hint', { categories: backup.categories.length, links: backup.links.length }),
      confirmLabel: t('nav.json.replace'),
      tone: 'danger',
    })
    if (!confirmed) return
    setJsonStatus('importing')
    setJsonError(null)
    try {
      const result = await navApi.restoreBackup(backup, requestTokens(useNavStore.getState().unlocks))
      setJsonStatus('done')
      setJsonPreview(null)
      toast({
        title: t('nav.json.restore_done'),
        description: result.unlockedCategoryNames.length
          ? t('nav.json.unlocked', { names: result.unlockedCategoryNames.join(', ') })
          : t('nav.json.restore_progress', { categories: result.restoredCategories, links: result.restoredLinks }),
        tone: 'success',
      })
      useNavStore.getState().selectCategory(null)
      await useNavStore.getState().load(true)
    } catch (error) {
      setJsonStatus('error')
      setJsonError(navErrorMessage(error))
    }
  }

  async function executeJsonImport(plan: ChunkedImportPlan, offset: number, initialCounts: ImportCounts): Promise<void> {
    setJsonStatus('importing')
    setJsonError(null)
    try {
      const result = await runChunkedImport(plan, offset, initialCounts, (nextCounts, nextOffset) => {
        setJsonCounts(nextCounts)
        setJsonOffset(nextOffset ?? plan.links.length)
      })
      useNavStore.getState().selectCategory(null)
      await useNavStore.getState().load(true)
      const refreshError = useNavStore.getState().error
      if (refreshError) {
        setJsonStatus('error')
        setJsonError(navErrorMessage(new Error(refreshError)))
        return
      }
      setJsonStatus('done')
      setJsonPlan(null)
      setJsonPreview(null)
      toast({
        title: t('nav.import.done'),
        description: result.remapped > 0
          ? `${t('nav.import.progress', { imported: result.imported, skipped: result.skipped })} · ${t('nav.import.remapped', { remapped: result.remapped })}`
          : t('nav.import.progress', { imported: result.imported, skipped: result.skipped }),
        tone: 'success',
      })
    } catch (error) {
      setJsonStatus('error')
      setJsonError(navErrorMessage(error))
      await useNavStore.getState().load(true)
    }
  }

  async function importCloudNav(parsed: CloudNavParseResult): Promise<void> {
    if (!parsed.links.length && !parsed.categories.length) {
      setJsonError(t('nav.json.empty'))
      return
    }
    const plan: ChunkedImportPlan = {
      links: parsed.links,
      categories: parsed.categories,
      skipExisting: skipExistingJson,
    }
    const initialCounts = { imported: 0, skipped: parsed.stats.skippedLinks, remapped: 0 }
    setJsonPlan(plan)
    setJsonOffset(0)
    setJsonCounts(initialCounts)
    await executeJsonImport(plan, 0, initialCounts)
  }

  function cloudNavWarnings(parsed: CloudNavParseResult): string[] {
    const warnings: string[] = []
    if (parsed.stats.passwordsSkipped) warnings.push(tCount('nav.json.warn_passwords', parsed.stats.passwordsSkipped))
    if (parsed.stats.repairedUrls) warnings.push(tCount('nav.json.warn_repaired', parsed.stats.repairedUrls))
    if (parsed.stats.invalidUrls) warnings.push(tCount('nav.json.warn_invalid', parsed.stats.invalidUrls))
    if (parsed.stats.duplicateUrls) warnings.push(tCount('nav.json.warn_duplicates', parsed.stats.duplicateUrls))
    if (parsed.stats.orphanLinks) warnings.push(tCount('nav.json.warn_orphans', parsed.stats.orphanLinks, { folder: t('nav.uncategorized') }))
    if (parsed.stats.flattenedCategories) warnings.push(tCount('nav.json.warn_flattened', parsed.stats.flattenedCategories))
    if (parsed.stats.iconFallbacks) warnings.push(tCount('nav.json.warn_icons', parsed.stats.iconFallbacks))
    return warnings
  }

  function handleFile(file: File): void {
    if (busy) return
    if (isBookmarkFile(file)) void importFile(file)
    else if (isJsonFile(file)) void previewJson(file)
    else toast({ title: t('nav.error.bad_request'), tone: 'danger' })
  }

  function exportAll(): void {
    try {
      const html = exportBookmarkHtml(links, categories, {
        origin: window.location.origin,
        uncategorizedName: NAV_UNCATEGORIZED,
      })
      downloadTextFile('bookmarks.html', html, 'text/html;charset=utf-8')
      toast({ title: t('nav.export.done'), tone: 'success' })
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      className="nav-surface"
      title={t('nav.import.title')}
      width={IMPORT_WIDTH}
      dismissible={!busy}
      footer={
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {t('nav.close')}
        </Button>
      }
    >
      <div
        className={cn('flex flex-col gap-4 rounded-[var(--r-lg)]', dragging && 'outline outline-2 outline-offset-4 outline-[var(--accent)]')}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          const file = event.dataTransfer.files[0]
          if (file) handleFile(file)
        }}
      >
        <section className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
          <div>
            <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('nav.json.title')}</h3>
            <p className="mt-1 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{t('nav.json.hint')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              icon={<Download size={13} />}
              loading={jsonStatus === 'reading'}
              disabled={busy}
              onClick={() => void exportJson()}
            >
              {t('nav.json.export')}
            </Button>
            <Button
              variant="secondary"
              icon={<FileJson size={13} />}
              disabled={busy}
              onClick={() => jsonRef.current?.click()}
            >
              {t('nav.json.import')}
            </Button>
            <input
              ref={jsonRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void previewJson(file)
                event.target.value = ''
              }}
            />
          </div>
          <p className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('nav.json.drop')}</p>
          {jsonPreview && (
            <div className="flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
              <p className="min-w-0 truncate text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{jsonFileName}</p>
              {jsonPreview.kind === 'inkstone' ? (
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('nav.json.preview_inkstone', {
                    categories: jsonPreview.backup.categories.length,
                    links: jsonPreview.backup.links.length,
                    visits: Object.keys(jsonPreview.backup.visits ?? {}).length,
                  })}
                </p>
              ) : (
                <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {t('nav.json.preview_cloudnav', {
                    categories: jsonPreview.parsed.stats.categories,
                    links: jsonPreview.parsed.stats.links,
                  })}
                </p>
              )}
              <ul className="flex flex-col gap-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--warning)]">
                {jsonPreview.kind === 'inkstone' ? (
                  <>
                    <li>{t('nav.json.replace_warning')}</li>
                    {jsonPreview.backup.categories.some((category) => category.hasPassword) && (
                      <li>{tCount('nav.json.warn_locked', jsonPreview.backup.categories.filter((category) => category.hasPassword).length)}</li>
                    )}
                  </>
                ) : (
                  cloudNavWarnings(jsonPreview.parsed).map((warning) => <li key={warning}>{warning}</li>)
                )}
              </ul>
              {jsonPreview.kind === 'cloudnav' && (
                <Checkbox
                  checked={skipExistingJson}
                  onChange={setSkipExistingJson}
                  label={t('nav.json.skip_existing')}
                  disabled={busy}
                />
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" onClick={resetJson} disabled={busy}>
                  {t('nav.cancel')}
                </Button>
                {jsonPreview.kind === 'inkstone' ? (
                  <Button variant="primary" disabled={busy} onClick={() => void restoreInkstone(jsonPreview.backup)}>
                    {t('nav.json.replace')}
                  </Button>
                ) : (
                  <Button variant="primary" disabled={busy} onClick={() => void importCloudNav(jsonPreview.parsed)}>
                    {t('nav.json.merge')}
                  </Button>
                )}
              </div>
            </div>
          )}
          {jsonStatus === 'importing' && (
            <p role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {jsonPreview?.kind === 'cloudnav'
                ? t('nav.import.progress', { imported: jsonCounts.imported, skipped: jsonCounts.skipped })
                : t('nav.json.importing')}
            </p>
          )}
          {jsonStatus === 'done' && (
            <p role="status" className="text-[length:var(--text-12)] text-[var(--success)]">{t('nav.json.restore_done')}</p>
          )}
          {jsonError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-12)] text-[var(--danger)]">
              <span>{jsonError}</span>
              {jsonPlan && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void executeJsonImport(jsonPlan, jsonOffset, jsonCounts)}>{t('nav.retry')}</Button>}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
          <p className="text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">
            {t('nav.import.hint')}
          </p>
          <Checkbox
            checked={skipExisting}
            onChange={setSkipExisting}
            label={t('nav.import.skip_existing')}
            disabled={busy}
          />
          <input
            ref={fileRef}
            type="file"
            accept=".html,.htm,text/html"
            className="hidden"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void importFile(file)
              event.target.value = ''
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              icon={<FileUp size={13} />}
              loading={busy}
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {t('nav.import.choose')}
            </Button>
            {fileName && (
              <span className="min-w-0 max-w-full truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                {fileName}
              </span>
            )}
          </div>
          {(status === 'importing' || status === 'done') && (
            <p role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {t('nav.import.progress', { imported: counts.imported, skipped: counts.skipped })}
            </p>
          )}
          {status === 'error' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-12)] text-[var(--danger)]">
              <span>{htmlError ?? t('nav.import.failed')}</span>
              {htmlPlan && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void executeHtmlImport(htmlPlan, htmlOffset, counts)}>{t('nav.retry')}</Button>}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button icon={<Download size={13} />} disabled={busy} onClick={exportAll}>
            {t('nav.export')}
          </Button>
          {lockedCount > 0 && (
            <p className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--warning)]">
              {tCount('nav.import.locked_hint', lockedCount)}
            </p>
          )}
        </section>
      </div>
    </Modal>
  )
}

/**
 * The link as a code a phone camera can read. The plate stays white in both themes, because a dark
 * frame would cut into the quiet zone the scanner needs around the code.
 */
export function QrModal({ open, onClose, url, title }: {
  open: boolean
  onClose: () => void
  url: string
  title: string
}) {
  const value = useMemo(() => absoluteUrl(url), [url])
  return (
    <Modal
      open={open}
      onClose={onClose}
      className="nav-surface"
      title={t('nav.qr.title')}
      description={title || t('nav.uncategorized')}
      width={QR_WIDTH}
    >
      <div className="flex flex-col items-center gap-3 py-2">
        <div className="rounded-[var(--r-xl)] border border-[var(--border-default)] bg-[var(--plate-lightest)] p-4 shadow-[var(--shadow-soft)]">
          <QRCodeSVG
            value={value}
            size={QR_SIZE}
            level="M"
            marginSize={1}
            title={title || t('nav.qr.title')}
          />
        </div>
        <p className="max-w-full break-all text-center font-mono text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {value}
        </p>
        <p className="max-w-xs text-center text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {t('nav.qr.hint')}
        </p>
      </div>
    </Modal>
  )
}
