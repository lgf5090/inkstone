import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { Checkbox, Input, Segmented, Select, Textarea } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { downloadBlobFile } from '../download-bundle'
import { logger } from '../logger'
import {
  PLAYLIST_OCR_MAX_FILE_BYTES,
  PlaylistOcrError,
  recognizePlaylistScreenshot,
} from '../playlist-ocr'
import {
  PlaylistImportError,
  chosenTrackForItem,
  commitMatchedPlaylist,
  fetchQqPlaylistEntries,
  importNeteasePlaylist,
  matchPlaylistTextEntries,
  parseNeteasePlaylistId,
  parsePlaylistLinkSource,
  parsePlaylistText,
  playlistMatchCsv,
  playlistMatchJson,
  playlistMatchStats,
  type PlaylistMatchItem,
  type PlaylistTextOrder,
} from '../playlist-import'
import { isImeComposing } from '../../../lib/ime'
import { musicText } from './labels'

function ManualSearch({ onPick, disabled }: { onPick: (tracks: import('@shared/music/model').MusicTrack[]) => void; disabled?: boolean }): ReactElement {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    if (!query.trim() || busy) return
    setBusy(true)
    try {
      const answer = await musicApi.search('song', query.trim(), 1, 10)
      onPick(answer.tracks)
    } catch (error) {
      logger.warn('music/playlist-import', '[inkstone] Manual candidate search failed:', error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-1 flex items-center gap-1">
      <Input
        value={query}
        disabled={disabled || busy}
        placeholder={musicText('music.import.manual_search_placeholder')}
        aria-label={musicText('music.import.manual_search_placeholder')}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !isImeComposing(event)) { event.preventDefault(); void run() } }}
      />
      <Button type="button" size="sm" variant="ghost" loading={busy} disabled={disabled || !query.trim()} onClick={() => void run()}>
        {musicText('music.import.manual_search_action')}
      </Button>
    </div>
  )
}

/** Paste a Netease/QQ playlist link or text list; review cross-source matches before creating a playlist. */
export function PlaylistImportDialog({
  open,
  onClose,
  onImported,
  initialValue,
}: {
  open: boolean
  onClose: () => void
  onImported: (playlistId: string) => void
  /** A playlist link shared from another app, prefilled for the reader to confirm. */
  initialValue?: string
}): ReactElement {
  const [value, setValue] = useState(initialValue?.trim() ?? '')
  const [mode, setMode] = useState<'link' | 'text' | 'ocr'>('link')
  const [order, setOrder] = useState<PlaylistTextOrder>('title-artist')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<PlaylistMatchItem[] | null>(null)
  const [name, setName] = useState('')
  const [selections, setSelections] = useState<Record<number, string>>({})
  const [textTruncated, setTextTruncated] = useState(false)
  const [ocrFile, setOcrFile] = useState<File | null>(null)
  const [ocrPreview, setOcrPreview] = useState('')
  const [ocrProgress, setOcrProgress] = useState(0)
  const [ocrDone, setOcrDone] = useState(false)
  const [ocrFallback, setOcrFallback] = useState(false)
  const [ocrExcluded, setOcrExcluded] = useState<ReadonlySet<number>>(new Set())
  const inputId = useId()
  const ocrFileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!ocrFile) {
      setOcrPreview('')
      return
    }
    const url = URL.createObjectURL(ocrFile)
    setOcrPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [ocrFile])

  useEffect(() => {
    if (!open) return
    const shared = initialValue?.trim() ?? ''
    if (!shared) return
    setValue(shared)
    setMode('link')
    setItems(null)
    setError(null)
    setSelections({})
    setTextTruncated(false)
    setOcrFile(null)
    setOcrProgress(0)
    setOcrDone(false)
    setOcrFallback(false)
    setOcrExcluded(new Set())
  }, [open, initialValue])

  const close = (): void => {
    if (busy) return
    setValue('')
    setItems(null)
    setError(null)
    setSelections({})
    setTextTruncated(false)
    setOcrFile(null)
    setOcrProgress(0)
    setOcrDone(false)
    setOcrFallback(false)
    setOcrExcluded(new Set())
    onClose()
  }

  const resetOcr = (): void => {
    setOcrDone(false)
    setOcrFallback(false)
    setOcrProgress(0)
    setOcrExcluded(new Set())
    setValue('')
  }

  const pickOcrFile = (file: File | undefined): void => {
    if (ocrFileInput.current) ocrFileInput.current.value = ''
    if (!file) return
    setError(null)
    if (!file.type.toLowerCase().startsWith('image/')) {
      setError(musicText('music.import.ocr_invalid'))
      return
    }
    if (file.size > PLAYLIST_OCR_MAX_FILE_BYTES) {
      setError(musicText('music.import.ocr_too_large'))
      return
    }
    resetOcr()
    setOcrFile(file)
  }

  const ocrErrorText = (reason: unknown): string => {
    if (reason instanceof PlaylistOcrError) {
      switch (reason.reason) {
        case 'invalid_image': return musicText('music.import.ocr_invalid')
        case 'too_large': return musicText('music.import.ocr_too_large')
        case 'empty': return musicText('music.import.ocr_empty')
        case 'decode_failed': return musicText('music.import.ocr_decode_failed')
        case 'ocr_unavailable': return musicText('music.import.ocr_unavailable')
      }
    }
    return musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) })
  }

  const runOcr = async (file: File): Promise<void> => {
    setError(null)
    setBusy(true)
    setOcrProgress(0)
    setItems(null)
    try {
      const result = await recognizePlaylistScreenshot(file, setOcrProgress)
      setValue(result.text)
      setOcrFallback(result.fallback)
      setOcrDone(true)
      setOcrExcluded(new Set())
      setName(musicText('music.import.ocr_default_name'))
    } catch (reason) {
      setError(ocrErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const finishImported = async (playlistId: string, playlistName: string, imported: number, skipped = 0): Promise<void> => {
    await useMusicLibrary.getState().load()
    useUi.getState().toast({
      title: musicText('music.import.success', { name: playlistName, count: imported }),
      tone: 'success',
      ...(skipped ? { description: musicText('music.import.failed_skipped', { count: skipped }) } : {}),
    })
    setValue('')
    setItems(null)
    onImported(playlistId)
    onClose()
  }

  const startTextMatch = async (entries: { title: string; artist: string }[], fallbackName: string): Promise<void> => {
    if (entries.length === 0) throw new PlaylistImportError('empty')
    const matched = await matchPlaylistTextEntries(entries)
    setName(fallbackName)
    setSelections({})
    setItems(matched)
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy || items) return
    if (mode === 'link') {
      const link = parsePlaylistLinkSource(value)
      if (!link) {
        setError(musicText('music.import.invalid'))
        return
      }
      setBusy(true)
      setError(null)
      try {
        if (link.provider === 'netease' && parseNeteasePlaylistId(value)) {
          const result = await importNeteasePlaylist(value, musicText('music.import.default_name'))
          await useMusicLibrary.getState().load()
          useUi.getState().toast({
            title: result.truncated
              ? musicText('music.import.partial', { count: result.imported })
              : musicText('music.import.success', { name: result.playlist.name, count: result.imported }),
            tone: result.truncated ? 'warning' : 'success',
          })
          setValue('')
          onImported(result.playlist.id)
          onClose()
          return
        }
        const entries = await fetchQqPlaylistEntries(value)
        await startTextMatch(entries, musicText('music.import.default_name'))
      } catch (reason) {
        if (reason instanceof PlaylistImportError) {
          if (reason.reason === 'qq_unavailable') {
            setError(musicText('music.import.qq_unavailable_hint', { detail: reason.message }))
          } else {
            setError(musicText(reason.reason === 'invalid' ? 'music.import.invalid' : 'music.import.empty'))
          }
        } else {
          setError(musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) }))
        }
      } finally {
        setBusy(false)
      }
      return
    }

    if (mode === 'ocr') {
      if (!ocrDone) {
        if (!ocrFile) return
        await runOcr(ocrFile)
        return
      }
      const parsed = parsePlaylistText(value, 200, order)
      const selected = parsed.entries.filter((_, index) => !ocrExcluded.has(index))
      if (selected.length === 0) {
        setError(musicText('music.import.ocr_empty'))
        return
      }
      setBusy(true)
      setError(null)
      setTextTruncated(parsed.truncated)
      try {
        await startTextMatch(selected, name.trim() || musicText('music.import.ocr_default_name'))
      } catch (reason) {
        setError(reason instanceof PlaylistImportError && reason.reason === 'empty'
          ? musicText('music.import.ocr_empty')
          : musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) }))
      } finally {
        setBusy(false)
      }
      return
    }

    const parsed = parsePlaylistText(value, 200, order)
    if (parsed.entries.length === 0) {
      setError(musicText('music.import.text_empty'))
      return
    }
    setBusy(true)
    setError(null)
    setTextTruncated(parsed.truncated)
    try {
      await startTextMatch(parsed.entries, musicText('music.import.text_default_name'))
    } catch (reason) {
      setError(reason instanceof PlaylistImportError && reason.reason === 'empty'
        ? musicText('music.import.text_empty')
        : musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const commit = async (): Promise<void> => {
    if (!items || busy) return
    const skippedCount = items.filter((item) => !chosenTrackForItem(item, selections)).length
    setBusy(true)
    setError(null)
    try {
      const result = await commitMatchedPlaylist(name, items, selections)
      await finishImported(result.playlist.id, result.playlist.name, result.imported, skippedCount)
    } catch (reason) {
      setError(reason instanceof PlaylistImportError && reason.reason === 'empty'
        ? musicText('music.import.select_at_least_one')
        : musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const stats = items ? playlistMatchStats(items) : null
  const ocrParsed = mode === 'ocr' && ocrDone ? parsePlaylistText(value, 200, order) : null
  const ocrEntries = ocrParsed?.entries ?? []
  const ocrSelectedCount = ocrEntries.filter((_, index) => !ocrExcluded.has(index)).length
  const skippedItems = items ? items.filter((item) => !chosenTrackForItem(item, selections)) : []
  const skippedDetailText = skippedItems.slice(0, 5).map((item) => item.query.title).join(' / ')
    + (skippedItems.length > 5 ? ` +${skippedItems.length - 5}` : '')
  const submitDisabled = busy || (mode === 'ocr'
    ? (!ocrDone ? !ocrFile : ocrSelectedCount === 0)
    : !value.trim())
  const exportBlob = (kind: 'csv' | 'json'): void => {
    if (!items) return
    const content = kind === 'csv' ? '\uFEFF' + playlistMatchCsv(items, selections) : playlistMatchJson(items, selections)
    downloadBlobFile(
      new Blob([content], { type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8' }),
      kind === 'csv' ? 'playlist-match.csv' : 'playlist-match.json',
    )
  }

  return (
    <Modal open={open} onClose={close} title={musicText('music.import.title')} description={musicText('music.import.description')} width={640} dismissible={!busy}>
      <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void submit(event) }}>
        <Segmented
          value={mode}
          options={[
            { value: 'link', label: musicText('music.import.mode_link') },
            { value: 'text', label: musicText('music.import.mode_text') },
            { value: 'ocr', label: musicText('music.import.mode_ocr') },
          ]}
          onChange={(next) => { if (!items) setMode(next) }}
          label={musicText('music.import.mode_label')}
          disabled={busy || Boolean(items)}
        />
        {(mode === 'text' || mode === 'ocr') && (
          <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{musicText('music.import.order_label')}</span>
            <Segmented
              value={order}
              options={[
                { value: 'title-artist', label: musicText('music.import.order_title_artist') },
                { value: 'artist-title', label: musicText('music.import.order_artist_title') },
              ]}
              onChange={setOrder}
              label={musicText('music.import.order_label')}
              disabled={busy || Boolean(items)}
            />
          </div>
        )}
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={mode === 'ocr' ? undefined : inputId} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText(mode === 'link' ? 'music.import.input_label' : mode === 'text' ? 'music.import.text_label' : 'music.import.ocr_label')}
          </label>
          {mode === 'link' ? (
            <Input id={inputId} placeholder={musicText('music.import.placeholder')} value={value} maxLength={2048} disabled={busy || Boolean(items)} onChange={(event) => setValue(event.target.value)} />
          ) : mode === 'text' ? (
            <Textarea id={inputId} placeholder={musicText('music.import.text_placeholder')} value={value} maxLength={20_000} rows={items ? 4 : 8} disabled={busy || Boolean(items)} onChange={(event) => setValue(event.target.value)} />
          ) : (
            <div className="flex flex-col gap-[var(--sp-2)]">
              <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={<ImageIcon size={14} />}
                  disabled={busy || Boolean(items)}
                  onClick={() => ocrFileInput.current?.click()}
                >
                  {musicText('music.import.ocr_pick')}
                </Button>
                <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {ocrFile?.name ?? musicText('music.import.ocr_hint')}
                </span>
                <input
                  ref={ocrFileInput}
                  id={inputId}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/bmp"
                  aria-label={musicText('music.import.ocr_label')}
                  hidden
                  onChange={(event) => pickOcrFile(event.target.files?.[0])}
                />
              </div>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {musicText('music.import.ocr_hint')}
              </p>
              {ocrFile && ocrPreview && (
                <div className="flex max-h-[180px] justify-center overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
                  <img src={ocrPreview} alt={musicText('music.import.ocr_image_alt')} className="max-h-[180px] w-auto object-contain" />
                </div>
              )}
              {ocrDone && (
                <div className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-2)]">
                  <label htmlFor={`${inputId}-text`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                    {musicText('music.import.ocr_preview')}
                  </label>
                  <Textarea
                    id={`${inputId}-text`}
                    value={value}
                    maxLength={20_000}
                    rows={items ? 4 : 6}
                    disabled={busy || Boolean(items)}
                    onChange={(event) => setValue(event.target.value)}
                  />
                  {ocrFallback && (
                    <p role="status" className="text-[length:var(--text-12)] text-[var(--warning)]">
                      {musicText('music.import.ocr_model_fallback')}
                    </p>
                  )}
                  <p role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {musicText('music.import.ocr_lines_count', { count: ocrEntries.length, selected: ocrSelectedCount })}
                  </p>
                  <ul className="flex max-h-44 flex-col gap-[var(--sp-1)] overflow-y-auto overscroll-contain">
                    {ocrEntries.map((entry, index) => (
                      <li key={index} className="flex items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-sm)] px-[var(--sp-1)] hover:bg-[var(--bg-hover)]">
                        <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                          {(entry.artist ? `${entry.artist} - ` : '') + entry.title}
                        </span>
                        <Checkbox
                          checked={!ocrExcluded.has(index)}
                          disabled={busy || Boolean(items)}
                          ariaLabel={`${musicText('music.import.ocr_include_row')} ${entry.title}`}
                          onChange={(checked) => {
                            setOcrExcluded((previous) => {
                              const next = new Set(previous)
                              if (checked) next.delete(index)
                              else next.add(index)
                              return next
                            })
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {busy && (
          <div role="status" aria-live="polite" className="flex flex-col gap-[var(--sp-1)]">
            <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {mode === 'ocr' && !ocrDone ? musicText('music.import.ocr_progress', { percent: Math.round(ocrProgress * 100) }) : musicText('music.import.busy')}
            </span>
            {mode === 'ocr' && !ocrDone && (
              <progress max={100} value={Math.round(ocrProgress * 100)} aria-label={musicText('music.import.ocr_progress_label')} className="h-2 w-full" />
            )}
          </div>
        )}
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}

        {items && stats && (
          <div className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-3)]">
            <p role="status" className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
              {musicText('music.import.summary_counts', { ok: stats.auto, pending: stats.pending, missing: stats.missing })}
            </p>
            {skippedItems.length > 0 && (
              <p role="status" className="text-[length:var(--text-12)] text-[var(--warning)]">
                {musicText('music.import.failed_details', { count: skippedItems.length, items: skippedDetailText })}
              </p>
            )}
            {textTruncated && (
              <p role="status" className="text-[length:var(--text-12)] text-[var(--warning)]">
                {musicText('music.import.text_truncated', { count: items.length })}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
              <Input value={name} aria-label={musicText('music.import.playlist_name')} placeholder={musicText('music.import.playlist_name')} onChange={(event) => setName(event.target.value)} />
              <Button type="button" size="sm" variant="ghost" onClick={() => {
                const next: Record<number, string> = { ...selections }
                for (const item of items) {
                  if (item.status === 'pending' && item.best && next[item.index] === undefined) next[item.index] = item.best.provider + ':' + item.best.id
                }
                setSelections(next)
              }}>
                {musicText('music.import.accept_pending')}
              </Button>
            </div>
            <ul className="flex max-h-56 flex-col gap-[var(--sp-2)] overflow-y-auto">
              {items.map((item) => {
                const selectValue = selections[item.index] ?? (item.status === 'auto' && item.best ? item.best.provider + ':' + item.best.id : '')
                return (
                  <li key={item.index} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-[var(--sp-2)] text-[length:var(--text-12)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[var(--text-primary)]">{(item.query.artist ? item.query.artist + ' - ' : '') + item.query.title}</span>
                      <span className="text-[var(--text-tertiary)]">{musicText(item.status === 'auto' ? 'music.import.status_auto' : item.status === 'pending' ? 'music.import.status_pending' : 'music.import.status_missing')}</span>
                    </div>
                    <Select
                      value={selectValue}
                      aria-label={item.query.title}
                      onChange={(event) => setSelections((current) => ({ ...current, [item.index]: event.target.value }))}
                    >
                      <option value="">{musicText('music.import.skip_row')}</option>
                      {item.candidates.map((candidate) => (
                        <option key={candidate.provider + ':' + candidate.id} value={candidate.provider + ':' + candidate.id}>
                          {candidate.title} · {candidate.provider}
                        </option>
                      ))}
                    </Select>
                    {item.candidates.length === 0 && (
                      <ManualSearch onPick={(tracks) => {
                        setItems((current) => current ? current.map((entry) => entry.index === item.index ? { ...entry, candidates: tracks.slice(0, 5), best: tracks[0] ?? entry.best } : entry) : current)
                      }} />
                    )}
                  </li>
                )
              })}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
              <div className="flex gap-1">
                <Button type="button" size="sm" variant="ghost" onClick={() => exportBlob('csv')}>{musicText('music.import.export_csv')}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => exportBlob('json')}>{musicText('music.import.export_json')}</Button>
              </div>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setItems(null); setError(null) }}>
                  {musicText('music.import.back_edit')}
                </Button>
                <Button type="button" size="sm" loading={busy} onClick={() => void commit()}>
                  {musicText('music.import.commit_matched')}
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={close}>
            {musicText('common.cancel')}
          </Button>
          {!items && (
            <Button variant="primary" size="sm" type="submit" loading={busy} disabled={submitDisabled}>
              {musicText(mode === 'text'
                ? 'music.import.match_action'
                : mode === 'ocr'
                  ? (ocrDone ? 'music.import.ocr_match_action' : 'music.import.ocr_action')
                  : 'music.import.action')}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  )
}
