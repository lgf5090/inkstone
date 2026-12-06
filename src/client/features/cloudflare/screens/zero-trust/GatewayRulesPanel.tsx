/**
 * Zero Trust Gateway rules: the ordering-sensitive policies that allow, block or inspect traffic.
 *
 * The panel edits name, action, filter layer, wirefilter expression, description, precedence and the
 * enabled flag. Updating keeps every other field the upstream rule carries because the server merges
 * the rule it read before writing.
 */
import { useEffect, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Switch } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { zeroTrustApi, type GatewayRule } from '../../api/zero-trust'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

const ACTIONS = [
  'allow', 'block', 'isolate', 'scan', 'on', 'off',
  'noscan', 'safesearch', 'ytrestricted', 'noisolate', 'override', 'l4_override',
  'egress', 'resolve', 'quarantine', 'redirect',
] as const
const FILTERS = ['dns', 'http', 'l4', 'egress', 'dns_resolver'] as const

function actionTone(action: string): 'success' | 'danger' | 'warning' | 'neutral' {
  if (action === 'allow' || action === 'on') return 'success'
  if (action === 'block' || action === 'off') return 'danger'
  if (action === 'isolate' || action === 'scan') return 'warning'
  return 'neutral'
}

export function GatewayRulesPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [rules, setRules] = useState<GatewayRule[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<GatewayRule | null>(null)
  const [name, setName] = useState('')
  const [action, setAction] = useState<string>('block')
  const [filter, setFilter] = useState<string>('dns')
  const [traffic, setTraffic] = useState('')
  const [description, setDescription] = useState('')
  const [precedence, setPrecedence] = useState('0')
  const [enabled, setEnabled] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    zeroTrustApi.gatewayRules(accountId)
      .then((body) => { if (!cancelled) setRules(body.rules) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  function openCreate(): void {
    setEditing(null)
    setName('')
    setAction('block')
    setFilter('dns')
    setTraffic('')
    setDescription('')
    setPrecedence('0')
    setEnabled(true)
    setFormOpen(true)
  }

  function openEdit(rule: GatewayRule): void {
    setEditing(rule)
    setName(rule.name)
    setAction(rule.action)
    setFilter(rule.filters[0] ?? '')
    setTraffic(rule.traffic)
    setDescription(rule.description)
    setPrecedence(String(rule.precedence))
    setEnabled(rule.enabled)
    setFormOpen(true)
  }

  async function save(): Promise<void> {
    if (busy || !name.trim() || !traffic.trim()) return
    setBusy(true)
    try {
      const input = {
        name: name.trim(),
        action,
        enabled,
        filters: filter ? [filter] : [],
        traffic: traffic.trim(),
        description: description.trim(),
        precedence: Number(precedence) || 0,
      }
      if (editing) await zeroTrustApi.updateGatewayRule(accountId, editing.id, input)
      else await zeroTrustApi.createGatewayRule(accountId, input)
      toast({ title: tcf('cloudflare.zt.gateway.rules.saved'), tone: 'success' })
      setFormOpen(false)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function remove(rule: GatewayRule): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.zt.delete_title'),
      description: tcf('cloudflare.zt.gateway.rules.delete_confirm', { name: rule.name }),
      confirmLabel: tcf('cloudflare.zt.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await zeroTrustApi.deleteGatewayRule(accountId, rule.id)
      toast({ title: tcf('cloudflare.zt.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const filterOptions = [
    { value: '', label: tcf('cloudflare.zt.gateway.rules.filter_any') },
    ...FILTERS.map((value) => ({ value, label: value })),
  ]

  return (
    <Panel
      title={tcf('cloudflare.zt.gateway.rules.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={openCreate}>
            {tcf('cloudflare.zt.gateway.rules.create')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : rules.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.zt.gateway.rules.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.zt.gateway.rules.title')}>
          <Table>
            <THead><Tr>
              <Th>{tcf('cloudflare.zt.name')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.rules.action')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.rules.filter')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.rules.traffic')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.rules.precedence')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.rules.enabled')}</Th>
              <Th sticky>{tcf('cloudflare.zt.actions')}</Th>
            </Tr></THead>
            <TBody>
              {rules.map((rule) => (
                <Tr key={rule.id}>
                  <Td>{rule.name}</Td>
                  <Td><Badge tone={actionTone(rule.action)}>{rule.action}</Badge></Td>
                  <Td>{rule.filters.join(', ') || '—'}</Td>
                  <Td className="max-w-80 truncate font-mono text-[length:var(--text-11)]" title={rule.traffic}>{rule.traffic || '—'}</Td>
                  <Td>{rule.precedence}</Td>
                  <Td>
                    <Badge tone={rule.enabled ? 'success' : 'neutral'}>
                      {rule.enabled ? tcf('cloudflare.zt.enabled') : tcf('cloudflare.zt.disabled')}
                    </Badge>
                  </Td>
                  <Td sticky>
                    <div className="flex items-center gap-1">
                      <IconButton label={tcf('cloudflare.zt.edit')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => openEdit(rule)}>
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton label={tcf('cloudflare.zt.delete')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => void remove(rule)}>
                        <Trash2 size={14} />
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
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? tcf('cloudflare.zt.gateway.rules.edit') : tcf('cloudflare.zt.gateway.rules.create')}
        width={680}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setFormOpen(false)}>{uiT('common.cancel')}</Button>
            <Button loading={busy} disabled={!name.trim() || !traffic.trim()} onClick={() => void save()}>
              {tcf('cloudflare.zt.save')}
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={tcf('cloudflare.zt.gateway.rules.name')} required>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={128} />
          </Field>
          <Field label={tcf('cloudflare.zt.gateway.rules.action')}>
            <SelectMenu
              label={tcf('cloudflare.zt.gateway.rules.action')}
              value={action}
              options={ACTIONS.map((value) => ({ value, label: value }))}
              onChange={setAction}
            />
          </Field>
          <Field label={tcf('cloudflare.zt.gateway.rules.filter')}>
            <SelectMenu
              label={tcf('cloudflare.zt.gateway.rules.filter')}
              value={filter}
              options={filterOptions}
              onChange={setFilter}
            />
          </Field>
          <Field label={tcf('cloudflare.zt.gateway.rules.precedence')}>
            <Input type="number" min={0} value={precedence} onChange={(event) => setPrecedence(event.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label={tcf('cloudflare.zt.gateway.rules.traffic')} hint={tcf('cloudflare.zt.gateway.rules.traffic_hint')} required>
              <Input
                value={traffic}
                onChange={(event) => setTraffic(event.target.value)}
                maxLength={2048}
                className="font-mono"
                placeholder={'dns.fqdn == "example.com"'}
              />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label={tcf('cloudflare.zt.gateway.rules.description')}>
              <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
            </Field>
          </div>
          <div className="flex items-center gap-2 sm:col-span-2">
            <Switch checked={enabled} onChange={setEnabled} label={tcf('cloudflare.zt.gateway.rules.enabled')} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{tcf('cloudflare.zt.gateway.rules.enabled')}</span>
          </div>
        </div>
      </Modal>
    </Panel>
  )
}
