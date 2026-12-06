/**
 * Zone health checks: the origin probes Cloudflare runs, with create/edit/pause/delete.
 *
 * A pause is a full PATCH of the same shape the form produces with `suspended` flipped, because
 * Cloudflare's PATCH treats omitted fields as unchanged only for the fields it knows about.
 */
import { useState } from 'react'
import { Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  healthChecksApi,
  type HealthCheck,
  type HealthCheckInput,
} from '../../api/health-checks'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { usePanelLoad } from '../dns/use-panel-load'

const DEFAULT_INPUT: HealthCheckInput = {
  name: '',
  address: '',
  type: 'HTTP',
  interval: 60,
  timeout: 5,
  retries: 2,
  suspended: false,
  description: '',
  port: 80,
  path: '/',
  method: 'GET',
  expectedCodes: '200',
  followRedirects: false,
  allowInsecure: false,
}

function toInput(check: HealthCheck, overrides: Partial<HealthCheckInput> = {}): HealthCheckInput {
  return {
    name: check.name,
    address: check.address,
    type: check.type === 'HTTPS' ? 'HTTPS' : 'HTTP',
    interval: check.interval ?? 60,
    timeout: check.timeout ?? 5,
    retries: check.retries ?? 2,
    suspended: check.suspended,
    description: check.description,
    port: check.http?.port ?? (check.type === 'HTTPS' ? 443 : 80),
    path: check.http?.path || '/',
    method: check.http?.method === 'HEAD' ? 'HEAD' : 'GET',
    expectedCodes: check.http?.expectedCodes.join(' ') || '200',
    followRedirects: check.http?.followRedirects ?? false,
    allowInsecure: check.http?.allowInsecure ?? false,
    ...overrides,
  }
}

export function HealthChecksPanel({
  accountId,
  zoneId,
  readOnly,
}: {
  accountId: string
  zoneId: string
  readOnly: boolean
}) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = usePanelLoad(
    () => healthChecksApi.list(accountId, zoneId),
    `${accountId}:${zoneId}:health-checks`,
  )
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<HealthCheck | null>(null)
  const [form, setForm] = useState<HealthCheckInput>(DEFAULT_INPUT)
  const [busy, setBusy] = useState(false)
  const [rowBusy, setRowBusy] = useState('')
  const checks = data?.healthChecks ?? []

  const patch = (next: Partial<HealthCheckInput>): void => setForm((current) => ({ ...current, ...next }))

  function openCreate(): void {
    setEditing(null)
    setForm(DEFAULT_INPUT)
    setOpen(true)
  }

  function openEdit(check: HealthCheck): void {
    setEditing(check)
    setForm(toInput(check))
    setOpen(true)
  }

  async function save(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      if (editing) await healthChecksApi.update(accountId, zoneId, editing.id, form)
      else await healthChecksApi.create(accountId, zoneId, form)
      toast({ title: editing ? tcf('cloudflare.network.health.updated') : tcf('cloudflare.network.health.created'), tone: 'success' })
      setOpen(false)
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function toggle(check: HealthCheck): Promise<void> {
    setRowBusy(check.id)
    try {
      await healthChecksApi.update(accountId, zoneId, check.id, toInput(check, { suspended: !check.suspended }))
      toast({
        title: check.suspended ? tcf('cloudflare.network.health.resumed') : tcf('cloudflare.network.health.paused'),
        tone: 'success',
      })
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setRowBusy('')
    }
  }

  async function remove(check: HealthCheck): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.health.delete_confirm', { name: check.name || check.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setRowBusy(check.id)
    try {
      await healthChecksApi.remove(accountId, zoneId, check.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setRowBusy('')
    }
  }

  return (
    <Panel
      title={tcf('cloudflare.network.health.title')}
      actions={(
        <Button size="sm" icon={<Plus size={13} />} disabled={readOnly || !zoneId} onClick={openCreate}>
          {tcf('cloudflare.network.health.create')}
        </Button>
      )}
    >
      {loading && !data ? <LoadingBlock /> : error && !data ? (
        <PanelError message={error} onRetry={reload} />
      ) : checks.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.network.health.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.network.health.title')}>
          <Table>
            <THead>
              <Tr>
                <Th>{tcf('cloudflare.network.health.name_address')}</Th>
                <Th>{tcf('cloudflare.network.health.probe')}</Th>
                <Th>{tcf('cloudflare.network.health.interval')}</Th>
                <Th>{tcf('cloudflare.network.status')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {checks.map((check) => (
                <Tr key={check.id}>
                  <Td>
                    <span className="block font-medium">{check.name || check.id}</span>
                    <span className="block font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{check.address}</span>
                  </Td>
                  <Td className="font-mono text-[length:var(--text-11-5)]">
                    {check.type} {check.http ? `${check.http.method} ${check.http.path}:${check.http.port}` : ''}
                  </Td>
                  <Td className="tabular text-[var(--text-tertiary)]">
                    {[check.interval, check.timeout, check.retries].map((value) => value ?? '—').join(' / ')}
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={check.suspended ? 'neutral' : check.status === 'unhealthy' ? 'danger' : 'success'}>
                        {check.suspended
                          ? tcf('cloudflare.network.health.suspended')
                          : check.status || tcf('cloudflare.network.health.unknown')}
                      </Badge>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-1">
                      <IconButton label={uiT('common.edit')} size="xs" disabled={readOnly || Boolean(rowBusy)} onClick={() => openEdit(check)}>
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton
                        label={check.suspended ? tcf('cloudflare.network.health.resume') : tcf('cloudflare.network.health.pause')}
                        size="xs"
                        disabled={readOnly || Boolean(rowBusy)}
                        onClick={() => void toggle(check)}
                      >
                        {check.suspended ? <Play size={13} /> : <Pause size={13} />}
                      </IconButton>
                      <IconButton label={uiT('common.delete')} size="xs" disabled={readOnly || Boolean(rowBusy)} onClick={() => void remove(check)}>
                        <Trash2 size={13} />
                      </IconButton>
                    </div>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? tcf('cloudflare.network.health.edit') : tcf('cloudflare.network.health.create')}
        width={620}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!form.name.trim() || !form.address.trim()}
              onClick={() => void save()}
            >
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Field label={tcf('cloudflare.network.health.name')} required className="min-w-40 flex-1">
              <Input value={form.name} maxLength={63} onChange={(event) => patch({ name: event.target.value })} />
            </Field>
            <Field label={tcf('cloudflare.network.health.address')} required className="min-w-48 flex-1">
              <Input
                value={form.address}
                placeholder="origin.example.com"
                className="font-mono text-[length:var(--text-11-5)]"
                onChange={(event) => patch({ address: event.target.value })}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="w-28">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.network.health.type')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.network.health.type')}
                value={form.type}
                options={[
                  { value: 'HTTP', label: 'HTTP' },
                  { value: 'HTTPS', label: 'HTTPS' },
                ]}
                onChange={(value) => patch({ type: value === 'HTTPS' ? 'HTTPS' : 'HTTP' })}
              />
            </div>
            <Field label={tcf('cloudflare.network.health.port')} className="w-28">
              <Input type="number" min={1} max={65535} value={String(form.port)} onChange={(event) => patch({ port: Number(event.target.value) })} />
            </Field>
            <Field label={tcf('cloudflare.network.health.path')} className="min-w-40 flex-1">
              <Input value={form.path} onChange={(event) => patch({ path: event.target.value })} />
            </Field>
            <div className="w-24">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.network.health.method')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.network.health.method')}
                value={form.method}
                options={[
                  { value: 'GET', label: 'GET' },
                  { value: 'HEAD', label: 'HEAD' },
                ]}
                onChange={(value) => patch({ method: value === 'HEAD' ? 'HEAD' : 'GET' })}
              />
            </div>
          </div>
          <Field label={tcf('cloudflare.network.health.expected_codes')}>
            <Input value={form.expectedCodes} onChange={(event) => patch({ expectedCodes: event.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field label={tcf('cloudflare.network.health.interval_seconds')} className="w-32">
              <Input type="number" min={15} max={3600} value={String(form.interval)} onChange={(event) => patch({ interval: Number(event.target.value) })} />
            </Field>
            <Field label={tcf('cloudflare.network.health.timeout_seconds')} className="w-32">
              <Input type="number" min={1} max={30} value={String(form.timeout)} onChange={(event) => patch({ timeout: Number(event.target.value) })} />
            </Field>
            <Field label={tcf('cloudflare.network.health.retries')} className="w-32">
              <Input type="number" min={0} max={10} value={String(form.retries)} onChange={(event) => patch({ retries: Number(event.target.value) })} />
            </Field>
          </div>
          <Field label={tcf('cloudflare.network.health.description')}>
            <Input value={form.description} maxLength={256} onChange={(event) => patch({ description: event.target.value })} />
          </Field>
          <div className="flex flex-wrap gap-4">
            <Checkbox checked={form.followRedirects} label={tcf('cloudflare.network.health.follow_redirects')} onChange={(next) => patch({ followRedirects: next })} />
            <Checkbox checked={form.allowInsecure} label={tcf('cloudflare.network.health.allow_insecure')} onChange={(next) => patch({ allowInsecure: next })} />
            <Checkbox checked={form.suspended} label={tcf('cloudflare.network.health.suspended')} onChange={(next) => patch({ suspended: next })} />
          </div>
        </div>
      </Modal>
    </Panel>
  )
}
