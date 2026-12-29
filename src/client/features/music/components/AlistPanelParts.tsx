import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { FileAudio, Folder, FolderInput } from 'lucide-react'
import type { MusicMount } from '@shared/music/model'
import type { MusicAlistEntry } from '@shared/music/api'
import { Button } from '../../../components/primitives'
import { Checkbox, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { formatBytes } from '@shared/music/format'
import { musicApi } from '../api'
import { NON_CREDENTIAL_AUTOCOMPLETE } from '../../../lib/autocomplete'
import { musicText } from './labels'

export function MountDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (mount: MusicMount) => void
}): ReactElement {
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [rootPath, setRootPath] = useState('/')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) setToken('')
  }, [open])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const answer = await musicApi.createAlistMount({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        rootPath: rootPath.trim() || '/',
        token,
      })
      onCreated(answer.mount)
      setName('')
      setBaseUrl('')
      setRootPath('/')
      setToken('')
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={musicText('music.cloud.alist.add')}
      width={560}
      dismissible={!busy}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>{musicText('common.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" form="alist-mount-form" loading={busy}>
            {musicText('music.cloud.alist.save')}
          </Button>
        </div>
      )}
    >
      <form id="alist-mount-form" onSubmit={(event) => { void submit(event) }} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {musicText('music.cloud.alist.name')}
          <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} />
        </label>
        <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {musicText('music.cloud.alist.url')}
          <Input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required maxLength={2048} placeholder="https://alist.example.com" inputMode="url" />
        </label>
        <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {musicText('music.cloud.alist.root')}
          <Input value={rootPath} onChange={(event) => setRootPath(event.target.value)} maxLength={1024} placeholder={musicText('music.cloud.alist.root_placeholder')} />
        </label>
        <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {musicText('music.cloud.alist.token')}
          <Input type="password" autoComplete={NON_CREDENTIAL_AUTOCOMPLETE} value={token} onChange={(event) => setToken(event.target.value)} required maxLength={4096} />
        </label>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
      </form>
    </Modal>
  )
}

export function EntryList({
  entries,
  onOpen,
  onImport,
  importingPath,
  selected,
  onToggle,
  onMove,
}: {
  entries: MusicAlistEntry[]
  onOpen: (entry: MusicAlistEntry) => void
  onImport: (entry: MusicAlistEntry) => void
  importingPath: string | null
  selected: ReadonlySet<string>
  onToggle: (path: string) => void
  onMove: (entry: MusicAlistEntry) => void
}): ReactElement {
  return (
    <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {entries.map((entry) => (
        <li key={entry.path} className="flex min-w-0 items-center gap-2 px-2">
          {!entry.isDirectory && (
            <Checkbox
              checked={selected.has(entry.path)}
              label={<span className="sr-only">{musicText('music.cloud.select_file', { name: entry.name })}</span>}
              className="size-8 min-h-0 justify-center"
              onChange={() => onToggle(entry.path)}
            />
          )}
          {entry.isDirectory ? (
            <button
              type="button"
              onClick={() => onOpen(entry)}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--r-sm)] px-1 py-2.5 text-left transition-colors hover:text-[var(--text-primary)]"
            >
              <Folder size={15} className="shrink-0 text-[var(--text-tertiary)]" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{entry.name}</span>
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-3 px-1 py-2.5">
              <FileAudio size={15} className="shrink-0 text-[var(--text-tertiary)]" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{entry.name}</span>
              <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{formatBytes(entry.sizeBytes)}</span>
            </div>
          )}
          {!entry.isDirectory && (
            <Button size="sm" variant="ghost" icon={<FolderInput size={13} />} onClick={() => onMove(entry)}>
              {musicText('music.cloud.move_title')}
            </Button>
          )}
          {!entry.isDirectory && entry.isMedia && (
            <Button
              size="sm"
              variant="ghost"
              loading={importingPath === entry.path}
              onClick={() => onImport(entry)}
            >
              {musicText('music.cloud.import')}
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}
