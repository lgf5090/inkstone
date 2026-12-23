import { useEffect, useState } from 'react'
import { Loader2, Pencil, Play, Plus, Power, RefreshCw, Trash2 } from 'lucide-react'
import type { ScheduledDatabaseTask } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Field, Input, Textarea } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { createScheduledTask, deleteScheduledTask, describeError, listScheduledTasks, runScheduledTask, updateScheduledTask } from './api'
import { notify } from './erd-view-support'

const SCHEDULE_PRESETS = [
  '*/15 * * * *',
  '0 * * * *',
  '0 3 * * *',
  '0 3 * * 1',
]

const DEFAULT_SCHEDULE = '0 * * * *'

interface TaskForm {
  name: string
  schedule: string
  sql: string
  enabled: boolean
  allowWrite: boolean
}

function initialForm(sql: string): TaskForm {
  return { name: '', schedule: DEFAULT_SCHEDULE, sql, enabled: true, allowWrite: false }
}

function formatTime(value: number | null): string {
  if (value === null) return t('development.database.tasks.never')
  return new Date(value).toLocaleString()
}

export function ScheduledTasksDialog({ open, onClose, connectionId, sql }: {
  open: boolean
  onClose: () => void
  connectionId: string
  sql: string
}) {
  const [tasks, setTasks] = useState<ScheduledDatabaseTask[]>([])
  const [form, setForm] = useState<TaskForm>(() => initialForm(sql))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reload = async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      setTasks(await listScheduledTasks())
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setForm(initialForm(sql))
    setEditingId(null)
    setError(null)
    void reload()
  }, [open, sql])

  const resetForm = () => {
    setForm(initialForm(sql))
    setEditingId(null)
    setError(null)
  }

  const submit = async (): Promise<void> => {
    if (!form.name.trim() || !form.sql.trim() || !form.schedule.trim()) return
    setBusy(true)
    setError(null)
    try {
      if (editingId) {
        await updateScheduledTask(editingId, {
          name: form.name.trim(),
          schedule: form.schedule.trim(),
          sql: form.sql,
          enabled: form.enabled,
          allowWrite: form.allowWrite,
        })
      } else {
        await createScheduledTask({
          connectionId,
          name: form.name.trim(),
          schedule: form.schedule.trim(),
          sql: form.sql,
          enabled: form.enabled,
          allowWrite: form.allowWrite,
        })
      }
      resetForm()
      await reload()
      notify(t('development.database.tasks.saved'), 'success')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (task: ScheduledDatabaseTask): void => {
    setEditingId(task.id)
    setForm({
      name: task.name,
      schedule: task.schedule,
      sql: task.sql,
      enabled: task.enabled,
      allowWrite: task.allowWrite,
    })
    setError(null)
  }

  const replaceTask = (updated: ScheduledDatabaseTask): void => {
    setTasks((current) => current.map((entry) => entry.id === updated.id ? updated : entry))
  }

  const runNow = async (task: ScheduledDatabaseTask): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      replaceTask(await runScheduledTask(task.id))
      notify(t('development.database.tasks.ran'), 'success')
    } catch (cause) {
      setError(describeError(cause))
      notify(t('development.database.tasks.run_failed'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const toggleTask = async (task: ScheduledDatabaseTask): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      replaceTask(await updateScheduledTask(task.id, { enabled: !task.enabled }))
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  const removeTask = async (task: ScheduledDatabaseTask): Promise<void> => {
    const ok = await confirm({
      title: t('development.database.tasks.delete'),
      description: task.name,
      confirmLabel: t('development.database.tasks.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    setError(null)
    try {
      await deleteScheduledTask(task.id)
      if (editingId === task.id) resetForm()
      await reload()
      notify(t('development.database.tasks.deleted'), 'success')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.database.tasks.scheduled_title')}
      description={t('development.database.tasks.scheduled_description')}
      width={720}
      footer={<Button variant="ghost" size="sm" onClick={onClose}>{t('development.database.common.close')}</Button>}
    >
      <div className="space-y-3">
        <form
          className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3"
          onSubmit={(event) => { event.preventDefault(); void submit() }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={t('development.database.tasks.name')}>
              <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} maxLength={100} />
            </Field>
            <Field label={t('development.database.tasks.schedule')}>
              <Input
                value={form.schedule}
                onChange={(event) => setForm({ ...form, schedule: event.target.value })}
                placeholder={t('development.database.tasks.schedule_placeholder')}
                list="scheduled-task-schedule-presets"
                className="font-mono"
              />
            </Field>
          </div>
          <datalist id="scheduled-task-schedule-presets">
            {SCHEDULE_PRESETS.map((preset) => <option key={preset} value={preset} />)}
          </datalist>
          <Field label={t('development.database.tasks.sql')}>
            <Textarea
              value={form.sql}
              onChange={(event) => setForm({ ...form, sql: event.target.value })}
              rows={4}
              className="font-mono text-[length:var(--text-12)]"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Checkbox checked={form.enabled} onChange={(enabled) => setForm({ ...form, enabled })} label={t('development.database.tasks.enabled')} />
            <Checkbox checked={form.allowWrite} onChange={(allowWrite) => setForm({ ...form, allowWrite })} label={t('development.database.tasks.allow_write')} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy || !form.name.trim() || !form.sql.trim() || !form.schedule.trim()}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              {editingId ? t('development.database.tasks.update') : t('development.database.tasks.create')}
            </Button>
            {editingId && (
              <Button type="button" variant="ghost" size="sm" onClick={resetForm}>
                {t('development.database.tasks.cancel_edit')}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => void reload()} disabled={loading || busy}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
              {t('development.database.tasks.refresh')}
            </Button>
          </div>
        </form>

        {error && <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}

        {loading && tasks.length === 0 ? (
          <div role="status" className="flex items-center justify-center gap-2 py-6 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            <Loader2 size={14} className="animate-spin" />
            {t('development.database.export.loading')}
          </div>
        ) : tasks.length === 0 ? (
          <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.tasks.scheduled_empty')}</p>
        ) : (
          <ul className="max-h-72 space-y-2 overflow-auto">
            {tasks.map((task) => (
              <li key={task.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{task.name}</span>
                  <span className="rounded bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{task.schedule}</span>
                  <span className={task.enabled ? 'text-[length:var(--text-11)] text-[var(--success)]' : 'text-[length:var(--text-11)] text-[var(--text-tertiary)]'}>
                    {task.enabled ? t('development.database.tasks.enabled') : t('development.database.tasks.disabled')}
                  </span>
                </div>
                <pre className="mt-1 max-h-16 overflow-hidden font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)] whitespace-pre-wrap break-all">{task.sql}</pre>
                <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  <div className="flex gap-1"><dt>{t('development.database.tasks.next_run')}:</dt><dd>{formatTime(task.nextRunAt)}</dd></div>
                  <div className="flex gap-1"><dt>{t('development.database.tasks.last_run')}:</dt><dd>{formatTime(task.lastRunAt)}</dd></div>
                  <div className="flex gap-1">
                    <dt>{t('development.database.tasks.last_status')}:</dt>
                    <dd className={task.lastStatus === 'error' ? 'text-[var(--danger)]' : task.lastStatus === 'success' ? 'text-[var(--success)]' : undefined}>
                      {task.lastStatus === 'error'
                        ? t('development.database.tasks.status_error')
                        : task.lastStatus === 'success' ? t('development.database.tasks.status_success') : '—'}
                    </dd>
                  </div>
                </dl>
                {task.lastError && <p className="mt-1 break-words text-[length:var(--text-11)] text-[var(--danger)]">{task.lastError}</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void runNow(task)}>
                    <Play size={12} />
                    {t('development.database.tasks.run_now')}
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => startEdit(task)}>
                    <Pencil size={12} />
                    {t('development.database.tasks.edit')}
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggleTask(task)}>
                    <Power size={12} />
                    {task.enabled ? t('development.database.tasks.disable') : t('development.database.tasks.enable')}
                  </Button>
                  <IconButton label={t('development.database.tasks.delete')} size="sm" disabled={busy} onClick={() => void removeTask(task)}>
                    <Trash2 size={12} />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}