/**
 * Subsonic-compatible server mounts (Navidrome, Gonic, Airsonic).
 *
 * Credentials are submitted once and never returned: the list only shows whether a secret is stored.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Server, Trash2 } from 'lucide-react'
import type { MusicMount } from '@shared/music/model'
import { Badge, Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { NON_CREDENTIAL_AUTOCOMPLETE } from '../../../lib/autocomplete'
import { musicApi } from '../api'
import { musicText } from './labels'

function mountAddress(mount: MusicMount): string {
  return `${mount.baseUrl.replace(/\/+$/, '')}${mount.rootPath && mount.rootPath !== '/' ? `/${mount.rootPath.replace(/^\/+/, '')}` : ''}`
}

export function SubsonicPanel(): ReactElement {
  const [mounts, setMounts] = useState<MusicMount[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [form, setForm] = useState({ name: '', baseUrl: '', rootPath: '/', username: '', password: '' })

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const answer = await musicApi.subsonicMounts()
      setMounts(answer.mounts)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await musicApi.createSubsonicMount({
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        baseUrl: form.baseUrl.trim(),
        rootPath: form.rootPath.trim() || '/',
        username: form.username.trim(),
        password: form.password,
      })
      setForm({ name: '', baseUrl: '', rootPath: '/', username: '', password: '' })
      setOpen(false)
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const runTest = async (mount: MusicMount): Promise<void> => {
    setTestingId(mount.id)
    setError(null)
    try {
      await musicApi.testSubsonicMount(mount.id)
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      await load()
    } finally {
      setTestingId(null)
    }
  }

  const remove = async (mount: MusicMount): Promise<void> => {
    const confirmed = await confirm({
      title: musicText('music.settings.cloud.subsonic_delete_title'),
      description: musicText('music.settings.cloud.subsonic_delete_desc', { name: mount.name }),
      confirmLabel: musicText('common.delete'),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await musicApi.deleteSubsonicMount(mount.id)
      setMounts((current) => current.filter((entry) => entry.id !== mount.id))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">
        {musicText('music.settings.cloud.subsonic_description')}
      </p>
      {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
      {loading && mounts.length === 0 && (
        <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('common.loading')}</p>
      )}
      {!loading && mounts.length === 0 && (
        <p className="rounded-[var(--r-md)] bg-[var(--bg-inset)] px-3 py-2 text-[length:var(--text-12)] leading-relaxed text-[var(--text-secondary)]">
          {musicText('music.settings.cloud.no_subsonic')}
        </p>
      )}
      {mounts.length > 0 && (
        <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          {mounts.map((mount) => (
            <li key={mount.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
              <Server size={15} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{mount.name}</span>
                <span className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{mountAddress(mount)}</span>
              </span>
              <Badge tone={mount.status === 'active' ? 'success' : 'warning'}>
                {musicText(mount.status === 'active' ? 'music.settings.cloud.alist_active' : 'music.settings.cloud.alist_error')}
              </Badge>
              <Button size="sm" variant="secondary" loading={testingId === mount.id} onClick={() => { void runTest(mount) }}>
                {musicText('music.settings.cloud.test')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 size={14} />}
                aria-label={musicText('music.settings.cloud.subsonic_delete_title')}
                onClick={() => { void remove(mount) }}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end">
        <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
          {musicText('music.settings.cloud.subsonic_add')}
        </Button>
      </div>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={musicText('music.settings.cloud.subsonic_add')}
        width={520}
        dismissible={!busy}
        footer={(
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {musicText('common.cancel')}
            </Button>
            <Button size="sm" variant="primary" type="submit" form="subsonic-mount-form" loading={busy}>
              {musicText('music.cloud.alist.save')}
            </Button>
          </div>
        )}
      >
        <form id="subsonic-mount-form" onSubmit={(event) => { void submit(event) }} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.cloud.alist.name')}
            <Input value={form.name} maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.cloud.alist.url')}
            <Input value={form.baseUrl} required maxLength={2048} inputMode="url" placeholder="https://music.example.com" onChange={(event) => setForm({ ...form, baseUrl: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.cloud.alist.root')}
            <Input value={form.rootPath} maxLength={1024} placeholder={musicText('music.cloud.alist.root_placeholder')} onChange={(event) => setForm({ ...form, rootPath: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.settings.cloud.subsonic_username')}
            <Input value={form.username} required maxLength={120} autoComplete={NON_CREDENTIAL_AUTOCOMPLETE} onChange={(event) => setForm({ ...form, username: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.settings.cloud.subsonic_password')}
            <Input type="password" value={form.password} required maxLength={4096} autoComplete={NON_CREDENTIAL_AUTOCOMPLETE} onChange={(event) => setForm({ ...form, password: event.target.value })} />
          </label>
        </form>
      </Modal>
    </div>
  )
}