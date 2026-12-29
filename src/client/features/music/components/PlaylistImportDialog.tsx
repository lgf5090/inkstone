import { useId, useState, type FormEvent, type ReactElement } from 'react'
import { Button } from '../../../components/primitives'
import { Input, Segmented, Select, Textarea } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { downloadBlobFile } from '../download-bundle'
import { logger } from '../logger'
import {
  PlaylistImportError,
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
}: {
  open: boolean
  onClose: () => void
  onImported: (playlistId: string) => void
}): ReactElement {
  const [value, setValue] = useState('')
  const [mode, setMode] = useState<'link' | 'text'>('link')
  const [order, setOrder] = useState<PlaylistTextOrder>('title-artist')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [items, setItems] = useState<PlaylistMatchItem[] | null>(null)
  const [name, setName] = useState('')
  const [selections, setSelections] = useState<Record<number, string>>({})
  const [textTruncated, setTextTruncated] = useState(false)
  const inputId = useId()

  const close = (): void => {
    if (busy) return
    setValue('')
    setItems(null)
    setError(null)
    setSelections({})
    setTextTruncated(false)
    onClose()
  }

  const finishImported = async (playlistId: string, playlistName: string, imported: number, skipped = 0): Promise<void> => {
    await useMusicLibrary.getState().load()
    useUi.getState().toast({
      title: musicText('music.import.success', { name: playlistName, count: imported }),
      tone: 'success',
      ...(skipped ? { description: musicText('music.import.text_skipped', { count: skipped }) } : {}),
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
    setBusy(true)
    setError(null)
    try {
      const result = await commitMatchedPlaylist(name, items, selections)
      await finishImported(result.playlist.id, result.playlist.name, result.imported)
    } catch (reason) {
      setError(reason instanceof PlaylistImportError && reason.reason === 'empty'
        ? musicText('music.import.select_at_least_one')
        : musicText('music.import.failed', { detail: reason instanceof Error ? reason.message : String(reason) }))
    } finally {
      setBusy(false)
    }
  }

  const stats = items ? playlistMatchStats(items) : null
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
          ]}
          onChange={(next) => { if (!items) setMode(next) }}
          label={musicText('music.import.mode_label')}
          disabled={busy || Boolean(items)}
        />
        {mode === 'text' && (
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
          <label htmlFor={inputId} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText(mode === 'link' ? 'music.import.input_label' : 'music.import.text_label')}
          </label>
          {mode === 'link' ? (
            <Input id={inputId} placeholder={musicText('music.import.placeholder')} value={value} maxLength={2048} disabled={busy || Boolean(items)} onChange={(event) => setValue(event.target.value)} />
          ) : (
            <Textarea id={inputId} placeholder={musicText('music.import.text_placeholder')} value={value} maxLength={20_000} rows={items ? 4 : 8} disabled={busy || Boolean(items)} onChange={(event) => setValue(event.target.value)} />
          )}
        </div>

        {busy && <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.import.busy')}</p>}
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}

        {items && stats && (
          <div className="flex flex-col gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] p-[var(--sp-3)]">
            <p role="status" className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
              {musicText('music.import.summary_counts', { ok: stats.auto, pending: stats.pending, missing: stats.missing })}
            </p>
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
            <Button variant="primary" size="sm" type="submit" loading={busy} disabled={!value.trim()}>
              {musicText(mode === 'text' ? 'music.import.match_action' : 'music.import.action')}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  )
}
