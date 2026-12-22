import { useEffect, useState } from 'react'
import { Plus, RefreshCw, Trash2 } from 'lucide-react'

import { LoadingBlock } from '../../../components/feedback'
import { Field, Input, Textarea } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { Badge, Button, IconButton } from '../../../components/primitives'
import { SelectMenu } from '../../../components/select-menu'
import { t as uiT } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'

import { cfErrorText } from '../api/client'
import { platformApi, type PlatformQueue, type QueueConsumerDetail } from '../api/platform'
import { useCfT } from '../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../components/Table'
import { Panel, PanelEmpty, PanelError } from './dashboard/Panel'

export function QueuePanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [queues, setQueues] = useState<PlatformQueue[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [detail, setDetail] = useState<PlatformQueue | null>(null)
  const [consumers, setConsumers] = useState<QueueConsumerDetail[]>([])
  const [consumersLoading, setConsumersLoading] = useState(false)
  const [consumersError, setConsumersError] = useState<string | null>(null)
  const [consumerNonce, setConsumerNonce] = useState(0)
  const [consumerOpen, setConsumerOpen] = useState(false)
  const [consumerScript, setConsumerScript] = useState('')
  const [consumerDlq, setConsumerDlq] = useState('')
  const [consumerBatch, setConsumerBatch] = useState('')
  const [consumerRetries, setConsumerRetries] = useState('')
  const [queueBusy, setQueueBusy] = useState(false)
  const [messageBody, setMessageBody] = useState('')
  const [messageType, setMessageType] = useState<'text' | 'json'>('text')
  const [messageDelay, setMessageDelay] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    platformApi.queues(accountId)
      .then((body) => { if (!cancelled) setQueues(body.queues) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  useEffect(() => {
    if (!detail) return
    let cancelled = false
    setConsumersLoading(true)
    setConsumersError(null)
    platformApi.queueConsumers(accountId, detail.id)
      .then((body) => { if (!cancelled) setConsumers(body.consumers) })
      .catch((reason: unknown) => { if (!cancelled) setConsumersError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setConsumersLoading(false) })
    return () => { cancelled = true }
  }, [accountId, detail, consumerNonce])

  function openDetail(queue: PlatformQueue): void {
    setDetail(queue)
    setConsumers([])
    setMessageBody('')
    setMessageDelay('')
  }

  async function create(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await platformApi.createQueue(accountId, name.trim())
      toast({ title: tcf('cloudflare.platform.queues.created'), tone: 'success' })
      setCreateOpen(false)
      setName('')
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function remove(queue: PlatformQueue): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.platform.delete_title'),
      description: tcf('cloudflare.platform.queues.delete_confirm', { name: queue.name }),
      confirmLabel: tcf('cloudflare.platform.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await platformApi.deleteQueue(accountId, queue.id)
      toast({ title: tcf('cloudflare.platform.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function addConsumer(): Promise<void> {
    if (!detail || queueBusy) return
    setQueueBusy(true)
    try {
      await platformApi.createQueueConsumer(accountId, detail.id, {
        scriptName: consumerScript.trim(),
        ...(consumerDlq.trim() ? { deadLetterQueue: consumerDlq.trim() } : {}),
        ...(consumerBatch.trim() ? { batchSize: Number(consumerBatch) } : {}),
        ...(consumerRetries.trim() ? { maxRetries: Number(consumerRetries) } : {}),
      })
      toast({ title: tcf('cloudflare.platform.queues.consumer_created'), tone: 'success' })
      setConsumerOpen(false)
      setConsumerScript('')
      setConsumerDlq('')
      setConsumerBatch('')
      setConsumerRetries('')
      setConsumerNonce((value) => value + 1)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setQueueBusy(false)
    }
  }

  async function removeConsumer(consumer: QueueConsumerDetail): Promise<void> {
    if (!detail) return
    const ok = await confirm({
      title: tcf('cloudflare.platform.delete_title'),
      description: tcf('cloudflare.platform.queues.consumer_delete_confirm', { name: consumer.scriptName || consumer.id }),
      confirmLabel: tcf('cloudflare.platform.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setQueueBusy(true)
    try {
      await platformApi.deleteQueueConsumer(accountId, detail.id, consumer.id)
      toast({ title: tcf('cloudflare.platform.queues.consumer_deleted'), tone: 'success' })
      setConsumerNonce((value) => value + 1)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setQueueBusy(false)
    }
  }

  async function purge(): Promise<void> {
    if (!detail || queueBusy) return
    const ok = await confirm({
      title: tcf('cloudflare.platform.queues.purge'),
      description: tcf('cloudflare.platform.queues.purge_confirm', { name: detail.name }),
      confirmLabel: tcf('cloudflare.platform.queues.purge'),
      tone: 'danger',
    })
    if (!ok) return
    setQueueBusy(true)
    try {
      await platformApi.purgeQueue(accountId, detail.id)
      toast({ title: tcf('cloudflare.platform.queues.purged'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setQueueBusy(false)
    }
  }

  async function sendMessage(): Promise<void> {
    if (!detail || queueBusy || !messageBody.trim()) return
    setQueueBusy(true)
    try {
      const result = await platformApi.pushQueueMessage(accountId, detail.id, {
        body: messageBody,
        contentType: messageType,
        ...(messageDelay.trim() ? { delaySeconds: Number(messageDelay) } : {}),
      })
      toast({
        title: tcf('cloudflare.platform.queues.message_sent', { count: result.backlogCount ?? '—' }),
        tone: 'success',
      })
      setMessageBody('')
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setQueueBusy(false)
    }
  }

  return (
    <Panel
      title={tcf('cloudflare.platform.queues.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={() => setCreateOpen(true)}>
            {tcf('cloudflare.platform.queues.create')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : queues.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.platform.queues.empty')}</PanelEmpty>
      ) : (
        <>
          <div className="hidden md:block">
            <TableScroll label={tcf('cloudflare.platform.queues.title')}>
              <Table>
                <THead>
                  <Tr>
                    <Th>{tcf('cloudflare.platform.name')}</Th>
                    <Th>{tcf('cloudflare.platform.id')}</Th>
                    <Th>{tcf('cloudflare.platform.queues.producers')}</Th>
                    <Th>{tcf('cloudflare.platform.queues.consumers')}</Th>
                    <Th>{tcf('cloudflare.platform.created')}</Th>
                    <Th sticky>{tcf('cloudflare.platform.actions')}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {queues.map((queue) => (
                    <Tr key={queue.id}>
                      <Td>{queue.name}</Td>
                      <Td className="font-mono text-[length:var(--text-11)]">{queue.id}</Td>
                      <Td>{queue.producerCount}</Td>
                      <Td>{queue.consumerCount}</Td>
                      <Td>{queue.createdOn}</Td>
                      <Td sticky>
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="ghost" onClick={() => openDetail(queue)}>{tcf('cloudflare.platform.detail')}</Button>
                          <IconButton label={tcf('cloudflare.platform.delete')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => void remove(queue)}>
                            <Trash2 size={14} />
                          </IconButton>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableScroll>
          </div>
          <div className="flex flex-col gap-2 md:hidden">
            {queues.map((queue) => (
              <div key={queue.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--text-primary)]">{queue.name}</p>
                    <p className="break-all font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{queue.id}</p>
                  </div>
                  <Badge tone="neutral">{queue.producerCount} / {queue.consumerCount}</Badge>
                </div>
                <div className="mt-2 flex justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={() => openDetail(queue)}>{tcf('cloudflare.platform.detail')}</Button>
                  <Button size="sm" variant="ghost" disabled={readOnly || busy} icon={<Trash2 size={14} />} onClick={() => void remove(queue)}>
                    {tcf('cloudflare.platform.delete')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={tcf('cloudflare.platform.queues.create')}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>{uiT('common.cancel')}</Button>
            <Button loading={busy} disabled={!name.trim()} onClick={() => void create()}>{tcf('cloudflare.platform.create')}</Button>
          </div>
        )}
      >
        <Field label={tcf('cloudflare.platform.queues.name')} required>
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} />
        </Field>
      </Modal>

      <Modal open={detail !== null} onClose={() => setDetail(null)} title={detail?.name ?? ''} width={760}>
        {detail ? (
          <div className="space-y-5">
            <dl className="grid grid-cols-1 gap-3 text-[length:var(--text-12-5)] sm:grid-cols-2">
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.platform.id')}</dt><dd className="break-all font-mono">{detail.id}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.platform.queues.delivery_delay')}</dt><dd>{detail.settings?.deliveryDelay ?? '—'}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.platform.queues.retention')}</dt><dd>{detail.settings?.messageRetention ?? '—'}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.platform.queues.paused')}</dt><dd>{detail.settings?.deliveryPaused ? tcf('cloudflare.platform.yes') : tcf('cloudflare.platform.no')}</dd></div>
              <div className="sm:col-span-2">
                <dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.platform.queues.producers')}</dt>
                <dd>{detail.producers.length ? detail.producers.map((item) => `${item.type}: ${item.label}`).join(', ') : tcf('cloudflare.platform.none')}</dd>
              </div>
            </dl>

            <section className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[length:var(--text-12)] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">
                  {tcf('cloudflare.platform.queues.consumers_title')}
                </h3>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={readOnly || queueBusy}
                    icon={<Plus size={13} />}
                    onClick={() => setConsumerOpen(true)}
                  >
                    {tcf('cloudflare.platform.queues.add_consumer')}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={readOnly || queueBusy}
                    loading={queueBusy}
                    onClick={() => void purge()}
                  >
                    {tcf('cloudflare.platform.queues.purge')}
                  </Button>
                </div>
              </div>
              {consumersLoading ? <LoadingBlock /> : consumersError ? (
                <PanelError message={consumersError} onRetry={() => setConsumerNonce((value) => value + 1)} />
              ) : consumers.length === 0 ? (
                <PanelEmpty>{tcf('cloudflare.platform.queues.no_consumers')}</PanelEmpty>
              ) : (
                <TableScroll label={tcf('cloudflare.platform.queues.consumers_title')}>
                  <Table>
                    <THead>
                      <Tr>
                        <Th>{tcf('cloudflare.platform.queues.script')}</Th>
                        <Th>{tcf('cloudflare.platform.queues.type')}</Th>
                        <Th>{tcf('cloudflare.platform.queues.dead_letter')}</Th>
                        <Th>{tcf('cloudflare.platform.queues.settings_batch')}</Th>
                        <Th>{tcf('cloudflare.platform.actions')}</Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {consumers.map((consumer) => (
                        <Tr key={consumer.id}>
                          <Td className="font-mono text-[length:var(--text-11-5)]">{consumer.scriptName || '—'}</Td>
                          <Td>{consumer.type || '—'}</Td>
                          <Td className="font-mono text-[length:var(--text-11-5)]">{consumer.deadLetterQueue || '—'}</Td>
                          <Td>{consumer.settings.batchSize ?? '—'} / {consumer.settings.maxRetries ?? '—'}</Td>
                          <Td>
                            <IconButton
                              label={tcf('cloudflare.platform.delete')}
                              size="xs"
                              disabled={readOnly || queueBusy}
                              onClick={() => void removeConsumer(consumer)}
                            >
                              <Trash2 size={13} />
                            </IconButton>
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </TableScroll>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-[length:var(--text-12)] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">
                {tcf('cloudflare.platform.queues.send_message')}
              </h3>
              <Field label={tcf('cloudflare.platform.queues.message_body')} required>
                <Textarea
                  value={messageBody}
                  rows={4}
                  className="font-mono text-[length:var(--text-11-5)]"
                  onChange={(event) => setMessageBody(event.target.value)}
                />
              </Field>
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-36">
                  <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                    {tcf('cloudflare.platform.queues.message_type')}
                  </p>
                  <SelectMenu
                    label={tcf('cloudflare.platform.queues.message_type')}
                    value={messageType}
                    options={[
                      { value: 'text', label: tcf('cloudflare.platform.queues.type_text') },
                      { value: 'json', label: tcf('cloudflare.platform.queues.type_json') },
                    ]}
                    onChange={(value) => setMessageType(value === 'json' ? 'json' : 'text')}
                  />
                </div>
                <Field label={tcf('cloudflare.platform.queues.message_delay')} className="w-40">
                  <Input
                    type="number"
                    min={0}
                    max={86400}
                    value={messageDelay}
                    onChange={(event) => setMessageDelay(event.target.value)}
                  />
                </Field>
                <Button
                  loading={queueBusy}
                  disabled={readOnly || !messageBody.trim()}
                  onClick={() => void sendMessage()}
                >
                  {tcf('cloudflare.platform.queues.send_message')}
                </Button>
              </div>
            </section>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={consumerOpen}
        onClose={() => setConsumerOpen(false)}
        title={tcf('cloudflare.platform.queues.add_consumer')}
        width={520}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConsumerOpen(false)} disabled={queueBusy}>
              {uiT('common.cancel')}
            </Button>
            <Button variant="primary" loading={queueBusy} disabled={!consumerScript.trim()} onClick={() => void addConsumer()}>
              {tcf('cloudflare.platform.queues.add_consumer')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.platform.queues.consumer_script')} required>
            <Input
              value={consumerScript}
              maxLength={63}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setConsumerScript(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.platform.queues.consumer_dlq')}>
            <Input
              value={consumerDlq}
              maxLength={64}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setConsumerDlq(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field label={tcf('cloudflare.platform.queues.consumer_batch')} className="w-36">
              <Input
                type="number"
                min={1}
                max={100}
                value={consumerBatch}
                onChange={(event) => setConsumerBatch(event.target.value)}
              />
            </Field>
            <Field label={tcf('cloudflare.platform.queues.consumer_retries')} className="w-36">
              <Input
                type="number"
                min={0}
                max={100}
                value={consumerRetries}
                onChange={(event) => setConsumerRetries(event.target.value)}
              />
            </Field>
          </div>
        </div>
      </Modal>
    </Panel>
  )
}
