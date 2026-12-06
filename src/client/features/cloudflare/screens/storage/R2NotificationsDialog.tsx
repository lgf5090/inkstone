/**
 * R2 event notifications: rules that forward object events to a Cloudflare Queue.
 *
 * Cloudflare groups rules by queue, so the dialog edits one queue at a time and lists the rules that
 * queue already has. Adding a rule is a PUT of the whole queue rule set; deleting a rule sends its id.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { storageApi, type R2EventNotification, type R2EventRule } from '../../api/storage'
import { useCfT } from '../../i18n'
import { Trash2 } from 'lucide-react'

const ACTIONS = ['PutObject', 'CopyObject', 'DeleteObject', 'CompleteMultipartUpload', 'LifecycleDeletion'] as const

export function R2NotificationsDialog({
  accountId,
  bucket,
  readOnly,
  onClose,
}: {
  accountId: string
  bucket: string
  readOnly: boolean
  onClose: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [queues, setQueues] = useState<R2EventNotification[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [queueId, setQueueId] = useState('')
  const [actions, setActions] = useState<string[]>(['PutObject'])
  const [prefix, setPrefix] = useState('')
  const [suffix, setSuffix] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    storageApi.listR2EventNotifications(accountId, bucket)
      .then((body) => { if (!cancelled) setQueues(body.queues) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, bucket, nonce])

  function toggleAction(action: string, next: boolean): void {
    setActions((current) => (next ? [...current, action] : current.filter((item) => item !== action)))
  }

  async function addRule(): Promise<void> {
    if (busy || !queueId.trim() || actions.length === 0) return
    setBusy(true)
    try {
      await storageApi.putR2EventNotification(accountId, bucket, queueId.trim(), [{
        actions,
        ...(prefix.trim() ? { prefix: prefix.trim() } : {}),
        ...(suffix.trim() ? { suffix: suffix.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
      }])
      toast({ title: t('cloudflare.storage.r2_event_saved'), tone: 'success' })
      setPrefix('')
      setSuffix('')
      setDescription('')
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeRule(rule: R2EventRule): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.storage.r2_event_delete_confirm', { queue: rule.queueName || rule.queueId, id: rule.ruleId }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await storageApi.deleteR2EventNotification(accountId, bucket, rule.queueId, [rule.ruleId])
      toast({ title: t('cloudflare.storage.r2_event_deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('cloudflare.storage.r2_events_title', { bucket })}
      width={760}
      dismissible={!busy}
      footer={<Button variant="secondary" onClick={onClose}>{uiT('common.close')}</Button>}
    >
      <div className="space-y-3">
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.storage.r2_events_hint')}</p>
        {loading ? <LoadingBlock /> : null}
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {!loading && queues.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('cloudflare.storage.r2_events_empty')}</p>
        ) : null}
        {queues.map((queue) => (
          <div key={queue.queueId} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
            <p className="mb-2 flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-primary)]">
              <span className="font-medium">{queue.queueName || queue.queueId}</span>
              <Badge tone="neutral">{queue.rules.length}</Badge>
            </p>
            <ul className="divide-y divide-[var(--border-subtle)]">
              {queue.rules.map((rule) => (
                <li key={rule.ruleId} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-[length:var(--text-11-5)]">
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {rule.actions.join(', ')}{rule.prefix ? ` · ${rule.prefix}` : ''}{rule.suffix ? ` · *${rule.suffix}` : ''}
                  </span>
                  <span className="max-w-48 truncate text-[var(--text-tertiary)]">{rule.description || rule.ruleId}</span>
                  <IconButton
                    label={uiT('common.delete')}
                    size="xs"
                    disabled={readOnly || busy}
                    onClick={() => { void removeRule(rule) }}
                  >
                    <Trash2 size={13} />
                  </IconButton>
                </li>
              ))}
            </ul>
          </div>
        ))}

        <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('cloudflare.storage.r2_event_queue')} hint={t('cloudflare.storage.r2_event_queue_hint')} required>
              <Input value={queueId} onChange={(event) => setQueueId(event.target.value)} className="font-mono" disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_event_description')}>
              <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={256} disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_event_prefix')}>
              <Input value={prefix} onChange={(event) => setPrefix(event.target.value)} disabled={readOnly} />
            </Field>
            <Field label={t('cloudflare.storage.r2_event_suffix')}>
              <Input value={suffix} onChange={(event) => setSuffix(event.target.value)} disabled={readOnly} />
            </Field>
          </div>
          <div>
            <p className="mb-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('cloudflare.storage.r2_event_actions')}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {ACTIONS.map((action) => (
                <Checkbox
                  key={action}
                  checked={actions.includes(action)}
                  onChange={(next) => toggleAction(action, next)}
                  label={action}
                  disabled={readOnly}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={readOnly || !queueId.trim() || actions.length === 0}
              onClick={() => void addRule()}
            >
              {t('cloudflare.storage.r2_event_add')}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
