/**
 * Account Turnstile widgets: list, create, edit, rotate a secret and delete.
 *
 * Cloudflare returns a widget secret only when it is created or rotated. The list therefore never
 * carries one, and the rotation dialog is the one place the new secret is shown — once.
 */
import { useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  turnstileApi,
  type TurnstileWidget,
  type TurnstileWidgetInput,
} from '../../api/turnstile'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { usePanelLoad } from '../dns/use-panel-load'

const DEFAULT_INPUT: TurnstileWidgetInput = {
  name: '',
  domains: [],
  mode: 'managed',
  region: 'world',
  clearanceLevel: '',
  botFightMode: false,
  offlabel: false,
}

function toInput(widget: TurnstileWidget): TurnstileWidgetInput {
  return {
    name: widget.name,
    domains: widget.domains,
    mode: widget.mode === 'invisible' || widget.mode === 'non-interactive' ? widget.mode : 'managed',
    region: widget.region === 'china' ? 'china' : 'world',
    clearanceLevel: ['no_clearance', 'jschallenge', 'managed', 'interactive'].includes(widget.clearanceLevel)
      ? widget.clearanceLevel as TurnstileWidgetInput['clearanceLevel']
      : '',
    botFightMode: widget.botFightMode,
    offlabel: widget.offlabel,
  }
}

export function TurnstilePanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = usePanelLoad(
    () => turnstileApi.list(accountId),
    `${accountId}:turnstile`,
  )
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<TurnstileWidget | null>(null)
  const [form, setForm] = useState<TurnstileWidgetInput>(DEFAULT_INPUT)
  const [domains, setDomains] = useState('')
  const [busy, setBusy] = useState(false)
  const [rowBusy, setRowBusy] = useState('')
  const [secret, setSecret] = useState<{ sitekey: string; secret: string } | null>(null)
  const widgets = data?.widgets ?? []

  const patch = (next: Partial<TurnstileWidgetInput>): void => setForm((current) => ({ ...current, ...next }))

  function openCreate(): void {
    setEditing(null)
    setForm(DEFAULT_INPUT)
    setDomains('')
    setOpen(true)
  }

  function openEdit(widget: TurnstileWidget): void {
    setEditing(widget)
    setForm(toInput(widget))
    setDomains(widget.domains.join(', '))
    setOpen(true)
  }

  async function save(): Promise<void> {
    if (busy) return
    const input: TurnstileWidgetInput = {
      ...form,
      domains: domains.split(/[\s,]+/).map((domain) => domain.trim()).filter(Boolean),
    }
    if (input.domains.length === 0) return
    setBusy(true)
    try {
      if (editing) await turnstileApi.update(accountId, editing.sitekey, input)
      else await turnstileApi.create(accountId, input)
      toast({ title: editing ? tcf('cloudflare.platform.turnstile.updated') : tcf('cloudflare.platform.turnstile.created'), tone: 'success' })
      setOpen(false)
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function rotate(widget: TurnstileWidget): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.platform.turnstile.rotate'),
      description: tcf('cloudflare.platform.turnstile.rotate_confirm', { name: widget.name || widget.sitekey }),
      confirmLabel: tcf('cloudflare.platform.turnstile.rotate'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setRowBusy(widget.sitekey)
    try {
      setSecret(await turnstileApi.rotate(accountId, widget.sitekey, true))
      toast({ title: tcf('cloudflare.platform.turnstile.rotated'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setRowBusy('')
    }
  }

  async function remove(widget: TurnstileWidget): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.platform.turnstile.delete_confirm', { name: widget.name || widget.sitekey }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setRowBusy(widget.sitekey)
    try {
      await turnstileApi.remove(accountId, widget.sitekey)
      toast({ title: tcf('cloudflare.platform.deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setRowBusy('')
    }
  }

  return (
    <Panel
      title={tcf('cloudflare.platform.turnstile.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={reload}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={openCreate}>
            {tcf('cloudflare.platform.turnstile.create')}
          </Button>
        </div>
      )}
    >
      {loading && !data ? <LoadingBlock /> : error && !data ? (
        <PanelError message={error} onRetry={reload} />
      ) : widgets.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.platform.turnstile.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.platform.turnstile.title')}>
          <Table>
            <THead>
              <Tr>
                <Th>{tcf('cloudflare.platform.turnstile.name')}</Th>
                <Th>{tcf('cloudflare.platform.turnstile.sitekey')}</Th>
                <Th>{tcf('cloudflare.platform.turnstile.domains')}</Th>
                <Th>{tcf('cloudflare.platform.turnstile.mode')}</Th>
                <Th>{tcf('cloudflare.platform.status')}</Th>
                <Th>{tcf('cloudflare.platform.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {widgets.map((widget) => (
                <Tr key={widget.sitekey}>
                  <Td className="font-medium">{widget.name || '—'}</Td>
                  <Td className="font-mono text-[length:var(--text-11)]">{widget.sitekey}</Td>
                  <Td className="max-w-64 truncate text-[var(--text-secondary)]" title={widget.domains.join(', ')}>
                    {widget.domains.join(', ') || '—'}
                  </Td>
                  <Td>{widget.mode || '—'}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone="neutral">{widget.region || 'world'}</Badge>
                      {widget.botFightMode ? <Badge tone="accent">{tcf('cloudflare.platform.turnstile.bot_fight_badge')}</Badge> : null}
                      {widget.offlabel ? <Badge tone="neutral">{tcf('cloudflare.platform.turnstile.offlabel_badge')}</Badge> : null}
                    </div>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-1">
                      <IconButton
                        label={tcf('cloudflare.platform.turnstile.rotate')}
                        size="xs"
                        variant="ghost"
                        disabled={readOnly || Boolean(rowBusy)}
                        onClick={() => void rotate(widget)}
                      >
                        <RefreshCw size={13} />
                      </IconButton>
                      <IconButton label={uiT('common.edit')} size="xs" disabled={readOnly || Boolean(rowBusy)} onClick={() => openEdit(widget)}>
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton label={uiT('common.delete')} size="xs" disabled={readOnly || Boolean(rowBusy)} onClick={() => void remove(widget)}>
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
        title={editing ? tcf('cloudflare.platform.turnstile.edit') : tcf('cloudflare.platform.turnstile.create')}
        width={600}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!form.name.trim() || !domains.trim()}
              onClick={() => void save()}
            >
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.platform.turnstile.name')} required>
            <Input value={form.name} maxLength={100} onChange={(event) => patch({ name: event.target.value })} />
          </Field>
          <Field label={tcf('cloudflare.platform.turnstile.domains')} hint={tcf('cloudflare.platform.turnstile.domains_hint')} required>
            <Input
              value={domains}
              placeholder={tcf('cloudflare.platform.turnstile.domains_placeholder')}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setDomains(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <div className="w-44">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.platform.turnstile.mode')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.platform.turnstile.mode')}
                value={form.mode}
                options={[
                  { value: 'managed', label: 'Managed' },
                  { value: 'non-interactive', label: 'Non-interactive' },
                  { value: 'invisible', label: 'Invisible' },
                ]}
                onChange={(value) => patch({ mode: value as TurnstileWidgetInput['mode'] })}
              />
            </div>
            <div className="w-36">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.platform.turnstile.region')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.platform.turnstile.region')}
                value={form.region}
                options={[
                  { value: 'world', label: 'World' },
                  { value: 'china', label: 'China' },
                ]}
                onChange={(value) => patch({ region: value === 'china' ? 'china' : 'world' })}
              />
            </div>
            <div className="w-48">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.platform.turnstile.clearance')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.platform.turnstile.clearance')}
                value={form.clearanceLevel}
                options={[
                  { value: '', label: tcf('cloudflare.platform.turnstile.default') },
                  { value: 'no_clearance', label: 'No clearance' },
                  { value: 'jschallenge', label: 'JS challenge' },
                  { value: 'managed', label: 'Managed' },
                  { value: 'interactive', label: 'Interactive' },
                ]}
                onChange={(value) => patch({ clearanceLevel: value as TurnstileWidgetInput['clearanceLevel'] })}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-4">
            <Checkbox checked={form.botFightMode} label={tcf('cloudflare.platform.turnstile.bot_fight')} onChange={(next) => patch({ botFightMode: next })} />
            <Checkbox checked={form.offlabel} label={tcf('cloudflare.platform.turnstile.offlabel')} onChange={(next) => patch({ offlabel: next })} />
          </div>
        </div>
      </Modal>

      <Modal open={secret !== null} onClose={() => setSecret(null)} title={tcf('cloudflare.platform.turnstile.secret_title')} width={560}>
        {secret ? (
          <div className="space-y-3">
            <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {tcf('cloudflare.platform.turnstile.secret_hint', { sitekey: secret.sitekey })}
            </p>
            <code className="block break-all rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-3 font-mono text-[length:var(--text-11-5)] text-[var(--text-primary)]">
              {secret.secret}
            </code>
            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => setSecret(null)}>{uiT('common.close')}</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </Panel>
  )
}
