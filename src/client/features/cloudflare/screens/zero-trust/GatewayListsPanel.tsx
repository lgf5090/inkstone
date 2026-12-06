/**
 * Zero Trust Gateway lists: reusable value sets referenced by Gateway rules.
 *
 * The panel treats the list as a name, a type, a description and one value per line. Item
 * descriptions are not editable here and travel through the server untouched when the list is
 * rewritten, so a dashboard-authored description is not lost by an edit from this screen.
 */
import { useEffect, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Textarea } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { zeroTrustApi, type GatewayList } from '../../api/zero-trust'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

const TYPES = ['DOMAIN', 'EMAIL', 'IP', 'URL', 'SERIAL', 'CATEGORY', 'LOCATION', 'DEVICE', 'AAGUID'] as const

function splitItems(value: string): string[] {
  return [...new Set(value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean))]
}

export function GatewayListsPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [lists, setLists] = useState<GatewayList[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<GatewayList | null>(null)
  const [name, setName] = useState('')
  const [type, setType] = useState<string>('DOMAIN')
  const [description, setDescription] = useState('')
  const [items, setItems] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    zeroTrustApi.gatewayLists(accountId)
      .then((body) => { if (!cancelled) setLists(body.lists) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  function openCreate(): void {
    setEditing(null)
    setName('')
    setType('DOMAIN')
    setDescription('')
    setItems('')
    setFormOpen(true)
  }

  function openEdit(list: GatewayList): void {
    setEditing(list)
    setName(list.name)
    setType(list.type || 'DOMAIN')
    setDescription(list.description)
    setItems(list.items.join('\n'))
    setFormOpen(true)
  }

  async function save(): Promise<void> {
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      const input = { name: name.trim(), type, description: description.trim(), items: splitItems(items) }
      if (editing) await zeroTrustApi.updateGatewayList(accountId, editing.id, input)
      else await zeroTrustApi.createGatewayList(accountId, input)
      toast({ title: tcf('cloudflare.zt.gateway.lists.saved'), tone: 'success' })
      setFormOpen(false)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function remove(list: GatewayList): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.zt.delete_title'),
      description: tcf('cloudflare.zt.gateway.lists.delete_confirm', { name: list.name }),
      confirmLabel: tcf('cloudflare.zt.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await zeroTrustApi.deleteGatewayList(accountId, list.id)
      toast({ title: tcf('cloudflare.zt.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel
      title={tcf('cloudflare.zt.gateway.lists.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={openCreate}>
            {tcf('cloudflare.zt.gateway.lists.create')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : lists.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.zt.gateway.lists.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.zt.gateway.lists.title')}>
          <Table>
            <THead><Tr>
              <Th>{tcf('cloudflare.zt.name')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.lists.type')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.lists.count')}</Th>
              <Th>{tcf('cloudflare.zt.gateway.lists.description')}</Th>
              <Th sticky>{tcf('cloudflare.zt.actions')}</Th>
            </Tr></THead>
            <TBody>
              {lists.map((list) => (
                <Tr key={list.id}>
                  <Td>{list.name}</Td>
                  <Td className="font-mono text-[length:var(--text-11)]">{list.type || '—'}</Td>
                  <Td>{list.count}</Td>
                  <Td className="max-w-80 truncate" title={list.description}>{list.description || '—'}</Td>
                  <Td sticky>
                    <div className="flex items-center gap-1">
                      <IconButton label={tcf('cloudflare.zt.edit')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => openEdit(list)}>
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton label={tcf('cloudflare.zt.delete')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => void remove(list)}>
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
        title={editing ? tcf('cloudflare.zt.gateway.lists.edit') : tcf('cloudflare.zt.gateway.lists.create')}
        width={680}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setFormOpen(false)}>{uiT('common.cancel')}</Button>
            <Button loading={busy} disabled={!name.trim()} onClick={() => void save()}>
              {tcf('cloudflare.zt.save')}
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={tcf('cloudflare.zt.gateway.lists.name')} required>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={128} />
          </Field>
          <Field label={tcf('cloudflare.zt.gateway.lists.type')}>
            <SelectMenu
              label={tcf('cloudflare.zt.gateway.lists.type')}
              value={type}
              options={TYPES.map((value) => ({ value, label: value }))}
              onChange={setType}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label={tcf('cloudflare.zt.gateway.lists.description')}>
              <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label={tcf('cloudflare.zt.gateway.lists.items')} hint={tcf('cloudflare.zt.gateway.lists.items_hint')}>
              <Textarea value={items} rows={6} onChange={(event) => setItems(event.target.value)} placeholder={'example.com\ncdn.example.com'} />
            </Field>
          </div>
        </div>
      </Modal>
    </Panel>
  )
}
