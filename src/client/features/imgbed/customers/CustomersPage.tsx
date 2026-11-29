import { useEffect, useState, type ReactElement } from 'react'
import { Eye, Trash2 } from 'lucide-react'
import { Button, Badge, IconButton } from '../../../components/primitives'
import { Field, Input, Switch } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi, imgbedQuery } from '../api'
import type { ImgbedFile } from '@shared/imgbed/model'
import { imgbedChannelDisplayName } from '@shared/imgbed/model'

interface Customer {
  ip: string
  address: string
  count: number
  lastUploadAt: number
  blocked: boolean
}

export function CustomersPage(): ReactElement {
  const [rows, setRows] = useState<Customer[] | null>(null)
  const [blockedEntries, setBlockedEntries] = useState<string[]>([])
  const [entry, setEntry] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [files, setFiles] = useState<{ ip: string; files: ImgbedFile[] } | null>(null)
  const [busyIp, setBusyIp] = useState<string | null>(null)
  const toast = useUi((state) => state.toast)
  const load = (): void => {
    setError('')
    imgbedApi<{ customers: Customer[]; blocked: string[] }>('/api/imgbed/manage/customers?count=200')
      .then((result) => { setRows(result.customers); setBlockedEntries(result.blocked) })
      .catch((reason: Error) => setError(reason.message))
  }
  useEffect(load, [])
  const toggle = async (row: Customer, blocked: boolean): Promise<void> => {
    setBusyIp(row.ip)
    try {
      if (blocked) await imgbedApi('/api/imgbed/manage/customers/blocked-ips', { method: 'POST', body: { ip: row.ip } })
      else await imgbedApi(`/api/imgbed/manage/customers/blocked-ips${imgbedQuery({ ip: row.ip })}`, { method: 'DELETE' })
      load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
      load()
    } finally { setBusyIp(null) }
  }
  const openFiles = async (ip: string): Promise<void> => {
    try {
      const result = await imgbedApi<{ files: ImgbedFile[] }>(`/api/imgbed/manage/customers/files${imgbedQuery({ ip, count: 200 })}`)
      setFiles({ ip, files: result.files })
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  const addBlocked = async (): Promise<void> => {
    if (!entry.trim()) return
    setAdding(true)
    try {
      await imgbedApi('/api/imgbed/manage/customers/blocked-ips', { method: 'POST', body: { ip: entry.trim() } })
      setEntry('')
      load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally { setAdding(false) }
  }
  const removeBlocked = async (ip: string): Promise<void> => {
    try {
      await imgbedApi(`/api/imgbed/manage/customers/blocked-ips${imgbedQuery({ ip })}`, { method: 'DELETE' })
      load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  if (error) return <Empty art="search" title={error} action={<Button onClick={load}>{t('imgbed.common.retry')}</Button>} />
  if (!rows) return <LoadingBlock label={t('imgbed.common.loading')} />
  return (
    <div className="p-3 md:p-5">
      <h2 className="mb-3 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{t('imgbed.customers.title')}</h2>
      <section className="mb-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3" aria-labelledby="imgbed-blacklist-title">
        <h3 id="imgbed-blacklist-title" className="mb-2 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.customers.blacklist')}</h3>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void addBlocked() }}>
          <Field label={t('imgbed.customers.ip_or_cidr')} hint={t('imgbed.customers.ip_or_cidr_hint')}>
            <Input value={entry} onChange={(event) => setEntry(event.target.value)} placeholder={t('imgbed.customers.ip_or_cidr_placeholder')} />
          </Field>
          <Button type="submit" loading={adding} disabled={!entry.trim()}>{t('imgbed.customers.add_blocked')}</Button>
        </form>
        {blockedEntries.length > 0 && <ul className="mt-3 flex flex-wrap gap-2">
          {blockedEntries.map((ip) => <li key={ip} className="flex items-center gap-2 rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-2 py-1 font-mono text-[length:var(--text-11)]">
            <span>{ip}</span><IconButton label={t('imgbed.customers.remove_blocked', { ip })} onClick={() => void removeBlocked(ip)}><Trash2 size={13} /></IconButton>
          </li>)}
        </ul>}
      </section>
      {!rows.length ? <Empty art="search" title={t('imgbed.customers.empty')} /> : (
        <div className="overflow-x-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          <table className="w-full min-w-[520px] text-left text-[length:var(--text-11-5)]">
            <thead className="bg-[var(--bg-sunken)] text-[var(--text-quaternary)]">
              <tr><th className="p-2">{t('imgbed.customers.ip')}</th><th className="p-2">{t('imgbed.customers.address')}</th><th className="p-2">{t('imgbed.customers.count')}</th><th className="p-2">{t('imgbed.customers.last')}</th><th className="p-2">{t('imgbed.customers.blocked')}</th><th className="p-2" /></tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {rows.map((row) => (
                <tr key={row.ip}>
                  <td className="p-2 font-mono text-[var(--text-primary)]">{row.ip}</td>
                  <td className="p-2 text-[var(--text-secondary)]">{row.address || '—'}</td>
                  <td className="p-2 text-[var(--text-secondary)]">{row.count}</td>
                  <td className="p-2 text-[var(--text-quaternary)]">{new Date(row.lastUploadAt).toLocaleString()}</td>
                  <td className="p-2"><Switch checked={row.blocked} disabled={busyIp === row.ip} onChange={(next) => void toggle(row, next)} label={row.blocked ? t('imgbed.customers.blocked') : t('imgbed.customers.allowed')} /></td>
                  <td className="p-2 text-right"><IconButton label={t('imgbed.library.files')} onClick={() => void openFiles(row.ip)}><Eye size={13} /></IconButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={Boolean(files)} onClose={() => setFiles(null)} title={files?.ip ?? ''} width={640}>
        {files && (
          <ul className="max-h-[60vh] divide-y divide-[var(--border-subtle)] overflow-auto">
            {files.files.map((file) => <li key={file.id} className="flex items-center gap-2 py-2"><span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{file.fileName}</span><Badge tone="neutral">{imgbedChannelDisplayName(file.channelName)}</Badge></li>)}
            {!files.files.length && <li className="py-4 text-center text-[var(--text-tertiary)]">{t('imgbed.customers.empty')}</li>}
          </ul>
        )}
      </Modal>
    </div>
  )
}
