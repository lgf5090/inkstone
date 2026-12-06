/**
 * Reusable Access policies: the account-level rules an application references by id.
 *
 * The editor only touches name, decision and email rules. Everything else the upstream policy
 * carries is preserved by the server, so an edit here cannot silently drop device posture or
 * approval settings configured in the Cloudflare dashboard.
 */
import { useEffect, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Textarea } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { zeroTrustApi, type AccessReusablePolicy } from '../../api/zero-trust'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

function splitEmails(value: string): string[] {
  return [...new Set(value.split(/[\s,;]+/).map((email) => email.trim()).filter(Boolean))]
}

export function PoliciesPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [policies, setPolicies] = useState<AccessReusablePolicy[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<AccessReusablePolicy | null>(null)
  const [name, setName] = useState('')
  const [decision, setDecision] = useState<'allow' | 'deny'>('allow')
  const [emails, setEmails] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    zeroTrustApi.policies(accountId)
      .then((body) => { if (!cancelled) setPolicies(body.policies) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  function openCreate(): void {
    setEditing(null)
    setName('')
    setDecision('allow')
    setEmails('')
    setFormOpen(true)
  }

  function openEdit(policy: AccessReusablePolicy): void {
    setEditing(policy)
    setName(policy.name)
    setDecision(policy.decision === 'deny' ? 'deny' : 'allow')
    setEmails(policy.emails.join('\n'))
    setFormOpen(true)
  }

  async function save(): Promise<void> {
    if (busy) return
    const emailList = splitEmails(emails)
    if (!name.trim() || emailList.length === 0) return
    setBusy(true)
    try {
      const input = { name: name.trim(), decision, emails: emailList }
      if (editing) await zeroTrustApi.updatePolicy(accountId, editing.id, input)
      else await zeroTrustApi.createPolicy(accountId, input)
      toast({ title: tcf('cloudflare.zt.policies.saved'), tone: 'success' })
      setFormOpen(false)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function remove(policy: AccessReusablePolicy): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.zt.delete_title'),
      description: tcf('cloudflare.zt.policies.delete_confirm', { name: policy.name }),
      confirmLabel: tcf('cloudflare.zt.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await zeroTrustApi.deletePolicy(accountId, policy.id)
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
      title={tcf('cloudflare.zt.policies.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={openCreate}>
            {tcf('cloudflare.zt.policies.create')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : policies.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.zt.policies.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.zt.policies.title')}>
          <Table>
            <THead><Tr>
              <Th>{tcf('cloudflare.zt.name')}</Th>
              <Th>{tcf('cloudflare.zt.policies.decision')}</Th>
              <Th>{tcf('cloudflare.zt.policies.emails')}</Th>
              <Th>{tcf('cloudflare.zt.policies.app_count')}</Th>
              <Th sticky>{tcf('cloudflare.zt.actions')}</Th>
            </Tr></THead>
            <TBody>
              {policies.map((policy) => (
                <Tr key={policy.id}>
                  <Td>{policy.name}</Td>
                  <Td>
                    <Badge tone={policy.decision === 'allow' ? 'success' : 'danger'}>{policy.decision}</Badge>
                  </Td>
                  <Td className="max-w-72 truncate" title={policy.emails.join(', ')}>
                    {policy.emails.join(', ') || '—'}
                  </Td>
                  <Td>{policy.appCount}</Td>
                  <Td sticky>
                    <div className="flex items-center gap-1">
                      <IconButton label={tcf('cloudflare.zt.edit')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => openEdit(policy)}>
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton label={tcf('cloudflare.zt.delete')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => void remove(policy)}>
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
        title={editing ? tcf('cloudflare.zt.policies.edit') : tcf('cloudflare.zt.policies.create')}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setFormOpen(false)}>{uiT('common.cancel')}</Button>
            <Button loading={busy} disabled={!name.trim() || splitEmails(emails).length === 0} onClick={() => void save()}>
              {tcf('cloudflare.zt.save')}
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-3">
          <Field label={tcf('cloudflare.zt.policies.name')} required>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={128} />
          </Field>
          <Field label={tcf('cloudflare.zt.policies.decision')}>
            <SelectMenu
              label={tcf('cloudflare.zt.policies.decision')}
              value={decision}
              options={[
                { value: 'allow', label: tcf('cloudflare.zt.policies.decision_allow') },
                { value: 'deny', label: tcf('cloudflare.zt.policies.decision_deny') },
              ]}
              onChange={(next) => setDecision(next as 'allow' | 'deny')}
            />
          </Field>
          <Field label={tcf('cloudflare.zt.policies.emails')} hint={tcf('cloudflare.zt.policies.emails_hint')} required>
            <Textarea value={emails} rows={4} onChange={(event) => setEmails(event.target.value)} placeholder={tcf('cloudflare.zt.policies.emails_placeholder')} />
          </Field>
        </div>
      </Modal>
    </Panel>
  )
}
