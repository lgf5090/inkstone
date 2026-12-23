import { useState } from 'react'
import { Clock, Play, Trash2 } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { readTaskTemplates, removeTaskTemplate, saveTaskTemplate, type TaskTemplate } from './task-templates'
import { ScheduledTasksDialog } from './ScheduledTasksDialog'

export function TaskTemplatesDialog({ open, onClose, sql, connectionId, canSchedule = false, onLoad, onRun }: {
  open: boolean
  onClose: () => void
  sql: string
  connectionId: string
  canSchedule?: boolean
  onLoad: (sql: string) => void
  onRun: (sql: string) => Promise<void>
}) {
  const [templates, setTemplates] = useState<TaskTemplate[]>(() => readTaskTemplates())
  const [name, setName] = useState('')
  const [scheduledOpen, setScheduledOpen] = useState(false)

  const save = () => {
    if (!name.trim() || !sql.trim()) return
    setTemplates(saveTaskTemplate(name, sql, connectionId))
    setName('')
  }

  if (scheduledOpen) {
    return (
      <ScheduledTasksDialog
        open={open}
        onClose={() => { setScheduledOpen(false); onClose() }}
        connectionId={connectionId}
        sql={sql}
      />
    )
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.database.tasks.title')}
      description={t('development.database.tasks.description')}
      width={560}
      footer={
        <>
          {canSchedule && (
            <Button variant="secondary" size="sm" onClick={() => setScheduledOpen(true)}>
              <Clock size={13} />
              {t('development.database.tasks.scheduled_open')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>{t('development.database.common.close')}</Button>
        </>
      }
    >
      <form className="mb-3 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); save() }}>
        <Field label={t('development.database.tasks.name')}>
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} className="h-8 min-w-48" aria-label={t('development.database.tasks.name')} />
        </Field>
        <Button type="submit" size="sm" disabled={!name.trim() || !sql.trim()}>{t('development.database.tasks.save_current')}</Button>
      </form>
      {templates.length === 0 ? (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.tasks.empty')}</p>
      ) : (
        <ul className="max-h-72 space-y-1.5 overflow-auto">
          {templates.map((template) => (
            <li key={template.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{template.name}</span>
                <IconButton label={t('development.database.editor.delete')} size="xs" onClick={() => setTemplates(removeTaskTemplate(template.id))}>
                  <Trash2 size={12} />
                </IconButton>
              </div>
              <pre className="mt-1 max-h-16 overflow-hidden font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)] whitespace-pre-wrap break-all">{template.sql}</pre>
              <div className="mt-1.5 flex gap-1.5">
                <Button variant="secondary" size="sm" onClick={() => { onLoad(template.sql); onClose() }}>{t('development.database.tasks.load')}</Button>
                <Button size="sm" onClick={() => { onRun(template.sql).catch(() => undefined); onClose() }}>
                  <Play size={12} />
                  {t('development.database.tasks.run')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}