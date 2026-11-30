import { useCallback, useEffect, useState } from 'react'
import { Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { Button, IconButton, Spinner } from '../../../components/primitives'
import { Field, Input, Segmented, Select, Switch } from '../../../components/form'
import { confirm, Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { AdminCard, AdminEmpty, AdminError, AdminForbidden, AdminLoading, AdminPage, adminT, formatAdminDateTime, useAdminOwner } from './shared'
import { CLOUDDRIVE_JOB_HANDLERS, clouddriveAdminApi, type CloudDriveJob } from './api-admin'

const JOB_HANDLER_LABELS: Readonly<Record<string, MessageKey | undefined>> = {
  cleanup_upload_sessions: 'clouddrive.admin.jobs.handler.cleanup_upload_sessions',
  purge_share_sessions: 'clouddrive.admin.jobs.handler.purge_share_sessions',
  purge_trash: 'clouddrive.admin.jobs.handler.purge_trash',
  refresh_storage_usage: 'clouddrive.admin.jobs.handler.refresh_storage_usage',
  backup_snapshot: 'clouddrive.admin.jobs.handler.backup_snapshot',
  reindex_initials: 'clouddrive.admin.jobs.handler.reindex_initials',
}

export function JobsPage() {
  const owner = useAdminOwner()
  const toast = useUi((state) => state.toast)
  const [jobs, setJobs] = useState<CloudDriveJob[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [busyJobId, setBusyJobId] = useState<string | null>(null)
  const [form, setForm] = useState({ handler: CLOUDDRIVE_JOB_HANDLERS[0] as string, name: '', scheduleType: 'interval', intervalSec: '3600', cron: '' })
  const actionBusy = creating || busyJobId !== null
  const cronFields = form.cron.trim().split(/\s+/).filter(Boolean).length
  const scheduleReady = form.scheduleType === 'interval'
    ? Number(form.intervalSec) >= 1
    : cronFields === 5

  const load = useCallback(async () => {
    setStatus('loading'); setError(null)
    try { setJobs((await clouddriveAdminApi.jobs()).jobs); setStatus('ready') } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setStatus('error') }
  }, [])
  useEffect(() => { if (owner) void load() }, [owner, load])
  if (!owner) return <AdminForbidden />

  const create = async () => {
    if (creating || !form.name.trim() || !scheduleReady) return
    setCreating(true)
    try {
      await clouddriveAdminApi.createJob({ handler: form.handler, name: form.name.trim(), scheduleType: form.scheduleType as 'interval' | 'cron', intervalSec: form.scheduleType === 'interval' ? Number(form.intervalSec) : null, cron: form.scheduleType === 'cron' ? form.cron : null, enabled: true })
      toast({ title: adminT('clouddrive.admin.jobs.saved') }); setOpen(false); await load()
    } catch (caught) { toast({ title: adminT('clouddrive.common.failed'), description: caught instanceof Error ? caught.message : String(caught), tone: 'danger' }) }
    finally { setCreating(false) }
  }

  const runJobAction = async (jobId: string, action: () => Promise<unknown>) => {
    if (actionBusy) return
    setBusyJobId(jobId)
    try {
      await action()
      await load()
    } catch (caught) {
      toast({ title: adminT('clouddrive.common.failed'), description: caught instanceof Error ? caught.message : String(caught), tone: 'danger' })
    } finally { setBusyJobId(null) }
  }

  return (
    <AdminPage title={adminT('clouddrive.admin.jobs.title')} description={adminT('clouddrive.admin.jobs.description')} actions={<><Button size="sm" variant="ghost" onClick={() => void load()}><RefreshCw size={13} /> {adminT('clouddrive.toolbar.refresh')}</Button><Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus size={13} /> {adminT('clouddrive.admin.jobs.new')}</Button></>}>
      {status === 'loading' && <AdminLoading />}
      {status === 'error' && <AdminError message={error} onRetry={() => void load()} />}
      {status === 'ready' && (jobs.length === 0 ? <AdminEmpty title={adminT('clouddrive.admin.jobs.empty')} /> : (
        <div className="flex flex-col gap-2">
          {jobs.map((job) => (
            <AdminCard key={job.id} title={<span className="flex items-center gap-2">{job.builtin ? adminT(JOB_HANDLER_LABELS[job.handler] ?? 'clouddrive.admin.jobs.handler') : job.name}{job.builtin && <span className="rounded-full bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-10)] font-normal text-[var(--text-tertiary)]">{adminT('clouddrive.admin.jobs.builtin')}</span>}</span>} actions={<><Switch checked={job.enabled} disabled={actionBusy} onChange={(value) => void runJobAction(job.id, () => clouddriveAdminApi.updateJob(job.id, { enabled: value }))} label={adminT('clouddrive.admin.jobs.enabled')} /><Button size="sm" variant="ghost" loading={busyJobId === job.id} disabled={actionBusy} onClick={() => void runJobAction(job.id, async () => { await clouddriveAdminApi.runJob(job.id); toast({ title: adminT('clouddrive.admin.jobs.run') }) })}><Play size={13} /> {adminT('clouddrive.admin.jobs.run')}</Button>{!job.builtin && <IconButton label={adminT('clouddrive.admin.jobs.delete')} disabled={actionBusy} aria-busy={busyJobId === job.id} onClick={async () => { if (await confirm({ title: adminT('clouddrive.admin.jobs.delete'), description: job.name, tone: 'danger' })) await runJobAction(job.id, () => clouddriveAdminApi.deleteJob(job.id)) }}>{busyJobId === job.id ? <Spinner size={13} /> : <Trash2 size={13} />}</IconButton>}</>}>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
                <span>{adminT(JOB_HANDLER_LABELS[job.handler] ?? 'clouddrive.admin.jobs.handler')}</span>
                <span>{job.scheduleType === 'interval' ? adminT('clouddrive.admin.jobs.interval_seconds', { count: job.intervalSec ?? 0 }) : job.cron}</span>
                <span>{adminT('clouddrive.admin.jobs.last')}: {formatAdminDateTime(job.lastRunAt)}</span>
                <span>{adminT('clouddrive.admin.jobs.next')}: {formatAdminDateTime(job.nextRunAfter)}</span>
              </div>
            </AdminCard>
          ))}
        </div>
      ))}
      <Modal open={open} onClose={() => { if (!creating) setOpen(false) }} title={adminT('clouddrive.admin.jobs.new')} width={480} footer={<><Button variant="ghost" disabled={creating} onClick={() => setOpen(false)}>{adminT('clouddrive.dialog.cancel')}</Button><Button variant="primary" loading={creating} disabled={!form.name.trim() || !scheduleReady} onClick={() => void create()}>{adminT('clouddrive.admin.jobs.save')}</Button></>}>
        <div className="grid gap-2">
          <Field label={adminT('clouddrive.admin.jobs.name')}><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
          <Field label={adminT('clouddrive.admin.jobs.handler')}><Select value={form.handler} onChange={(event) => setForm({ ...form, handler: event.target.value })}>{CLOUDDRIVE_JOB_HANDLERS.map((handler) => <option key={handler} value={handler}>{adminT(JOB_HANDLER_LABELS[handler]!)}</option>)}</Select></Field>
          <Field label={adminT('clouddrive.admin.jobs.schedule_type')}>
            <Segmented<'interval' | 'cron'>
              value={form.scheduleType as 'interval' | 'cron'}
              label={adminT('clouddrive.admin.jobs.schedule_type')}
              options={[
                { value: 'interval', label: adminT('clouddrive.admin.jobs.schedule_interval') },
                { value: 'cron', label: adminT('clouddrive.admin.jobs.schedule_cron') },
              ]}
              onChange={(scheduleType) => setForm({ ...form, scheduleType })}
            />
          </Field>
          {form.scheduleType === 'interval' ? (
            <Field label={adminT('clouddrive.admin.jobs.schedule_interval')} hint={adminT('clouddrive.admin.jobs.interval_hint')}>
              <Input type="number" min={1} value={form.intervalSec} onChange={(event) => setForm({ ...form, intervalSec: event.target.value })} />
            </Field>
          ) : (
            <Field
              label={adminT('clouddrive.admin.jobs.cron')}
              hint={cronFields === 5 ? adminT('clouddrive.admin.jobs.cron_hint') : adminT('clouddrive.admin.jobs.cron_fields', { count: cronFields })}
            >
              <Input value={form.cron} onChange={(event) => setForm({ ...form, cron: event.target.value })} invalid={form.cron.trim().length > 0 && cronFields !== 5} />
            </Field>
          )}
        </div>
      </Modal>
    </AdminPage>
  )
}
