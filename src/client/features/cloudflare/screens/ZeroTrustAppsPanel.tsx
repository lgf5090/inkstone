import { useEffect, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'

import { Checkbox, Field, Input } from '../../../components/form'
import { LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { Button, IconButton } from '../../../components/primitives'

import { t as uiT } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'

import { cfErrorText } from '../api/client'
import { zeroTrustApi, type AccessApp, type AccessPolicy, type AccessReusablePolicy } from '../api/zero-trust'
import { useCfT } from '../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../components/Table'
import { Panel, PanelEmpty, PanelError } from './dashboard/Panel'

export function AppsPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [apps, setApps] = useState<AccessApp[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [domain, setDomain] = useState('')
  const [allowedEmail, setAllowedEmail] = useState('')
  const [sessionDuration, setSessionDuration] = useState('')
  const [policyOptions, setPolicyOptions] = useState<AccessReusablePolicy[]>([])
  const [policyLoadError, setPolicyLoadError] = useState<string | null>(null)
  const [selectedPolicies, setSelectedPolicies] = useState<string[]>([])
  const [editing, setEditing] = useState<AccessApp | null>(null)
  const [editName, setEditName] = useState('')
  const [editDomain, setEditDomain] = useState('')
  const [editSession, setEditSession] = useState('')
  const [detail, setDetail] = useState<AccessApp | null>(null)
  const [policies, setPolicies] = useState<AccessPolicy[] | null>(null)
  const [policyError, setPolicyError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setPolicyOptions([])
    setSelectedPolicies([])
    zeroTrustApi.apps(accountId)
      .then((body) => { if (!cancelled) setApps(body.apps) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    zeroTrustApi.policies(accountId)
      .then((body) => { if (!cancelled) { setPolicyOptions(body.policies); setPolicyLoadError(null) } })
      .catch((reason: unknown) => { if (!cancelled) setPolicyLoadError(cfErrorText(reason)) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  async function openDetail(app: AccessApp): Promise<void> {
    setDetail(app)
    setPolicies(null)
    setPolicyError(null)
    try {
      setPolicies((await zeroTrustApi.appPolicies(accountId, app.id)).policies)
    } catch (reason) {
      setPolicyError(cfErrorText(reason))
    }
  }

  async function create(): Promise<void> {
    if (busy) return
    if (!name.trim() || !domain.trim()) return
    if (selectedPolicies.length === 0 && !allowedEmail.trim()) return
    setBusy(true)
    try {
      await zeroTrustApi.createApp(accountId, {
        name: name.trim(),
        domain: domain.trim(),
        allowedEmail: selectedPolicies.length === 0 ? allowedEmail.trim() : undefined,
        policyIds: selectedPolicies,
        sessionDuration: sessionDuration.trim() || undefined,
      })
      toast({ title: tcf('cloudflare.zt.apps.created'), tone: 'success' })
      setCreateOpen(false)
      setName('')
      setDomain('')
      setAllowedEmail('')
      setSessionDuration('')
      setSelectedPolicies([])
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function openEdit(app: AccessApp): void {
    setEditing(app)
    setEditName(app.name)
    setEditDomain(app.domain)
    setEditSession(app.sessionDuration)
  }

  async function saveEdit(): Promise<void> {
    if (busy || !editing || !editName.trim()) return
    setBusy(true)
    try {
      await zeroTrustApi.updateApp(accountId, editing.id, {
        name: editName.trim(),
        domain: editDomain.trim() || undefined,
        sessionDuration: editSession.trim() || undefined,
      })
      toast({ title: tcf('cloudflare.zt.apps.updated'), tone: 'success' })
      setEditing(null)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function togglePolicy(policyId: string, next: boolean): void {
    setSelectedPolicies((current) => (
      next ? [...current, policyId] : current.filter((id) => id !== policyId)
    ))
  }

  async function remove(app: AccessApp): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.zt.delete_title'),
      description: tcf('cloudflare.zt.apps.delete_confirm', { name: app.name }),
      confirmLabel: tcf('cloudflare.zt.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await zeroTrustApi.deleteApp(accountId, app.id)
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
      title={tcf('cloudflare.zt.apps.title')}
      actions={(
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" icon={<Plus size={14} />} disabled={readOnly} onClick={() => setCreateOpen(true)}>
            {tcf('cloudflare.zt.apps.create')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : error ? <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} /> : apps.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.zt.apps.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.zt.apps.title')}>
          <Table>
            <THead><Tr>
              <Th>{tcf('cloudflare.zt.name')}</Th>
              <Th>{tcf('cloudflare.zt.apps.domain')}</Th>
              <Th>{tcf('cloudflare.zt.type')}</Th>
              <Th>{tcf('cloudflare.zt.apps.session')}</Th>
              <Th sticky>{tcf('cloudflare.zt.actions')}</Th>
            </Tr></THead>
            <TBody>
              {apps.map((app) => (
                <Tr key={app.id}>
                  <Td>{app.name}</Td>
                  <Td className="break-all font-mono text-[length:var(--text-11)]">{app.domain}</Td>
                  <Td>{app.type}</Td>
                  <Td>{app.sessionDuration || '—'}</Td>
                  <Td sticky>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => void openDetail(app)}>{tcf('cloudflare.zt.detail')}</Button>
                      <IconButton label={tcf('cloudflare.zt.edit')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => openEdit(app)}>
                        <Pencil size={14} />
                      </IconButton>
                      <IconButton label={tcf('cloudflare.zt.delete')} size="sm" variant="ghost" disabled={readOnly || busy} onClick={() => void remove(app)}>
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
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={tcf('cloudflare.zt.apps.create')}
        width={680}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              loading={busy}
              disabled={!name.trim() || !domain.trim() || (selectedPolicies.length === 0 && !allowedEmail.trim())}
              onClick={() => void create()}
            >
              {tcf('cloudflare.zt.create')}
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-3">
          <Field label={tcf('cloudflare.zt.apps.name')} required>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={128} />
          </Field>
          <Field label={tcf('cloudflare.zt.apps.domain')} hint={tcf('cloudflare.zt.apps.domain_hint')} required>
            <Input value={domain} onChange={(event) => setDomain(event.target.value)} autoComplete="off" placeholder="zt-test.example.com" />
          </Field>
          <Field label={tcf('cloudflare.zt.apps.session')} hint={tcf('cloudflare.zt.apps.session_hint')}>
            <Input value={sessionDuration} onChange={(event) => setSessionDuration(event.target.value)} autoComplete="off" placeholder="24h" />
          </Field>
          <div className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-3">
            <p className="mb-1 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{tcf('cloudflare.zt.apps.policy_select')}</p>
            <p className="mb-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{tcf('cloudflare.zt.apps.policy_select_hint')}</p>
            {policyLoadError ? (
              <p role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">
                {tcf('cloudflare.zt.apps.policy_load_failed', { error: policyLoadError })}
              </p>
            ) : policyOptions.length === 0 ? (
              <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{tcf('cloudflare.zt.apps.no_policies_available')}</p>
            ) : (
              <div className="flex flex-col gap-1">
                {policyOptions.map((policy) => (
                  <Checkbox
                    key={policy.id}
                    checked={selectedPolicies.includes(policy.id)}
                    onChange={(next) => togglePolicy(policy.id, next)}
                    label={`${policy.name} · ${policy.decision} · ${policy.emails.join(', ')}`}
                  />
                ))}
              </div>
            )}
          </div>
          {selectedPolicies.length === 0 ? (
            <Field label={tcf('cloudflare.zt.apps.allowed_email')} hint={tcf('cloudflare.zt.apps.allowed_email_hint')} required>
              <Input value={allowedEmail} onChange={(event) => setAllowedEmail(event.target.value)} autoComplete="email" placeholder={tcf('cloudflare.zt.apps.allowed_email_placeholder')} />
            </Field>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={tcf('cloudflare.zt.apps.edit')}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>{uiT('common.cancel')}</Button>
            <Button loading={busy} disabled={!editName.trim() || !editDomain.trim()} onClick={() => void saveEdit()}>
              {tcf('cloudflare.zt.save')}
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-3">
          <Field label={tcf('cloudflare.zt.apps.name')} required>
            <Input value={editName} onChange={(event) => setEditName(event.target.value)} maxLength={128} />
          </Field>
          <Field label={tcf('cloudflare.zt.apps.domain')} hint={tcf('cloudflare.zt.apps.domain_hint')} required>
            <Input value={editDomain} onChange={(event) => setEditDomain(event.target.value)} autoComplete="off" />
          </Field>
          <Field label={tcf('cloudflare.zt.apps.session')} hint={tcf('cloudflare.zt.apps.session_hint')}>
            <Input value={editSession} onChange={(event) => setEditSession(event.target.value)} autoComplete="off" placeholder="24h" />
          </Field>
        </div>
      </Modal>

      <Modal open={detail !== null} onClose={() => setDetail(null)} title={detail?.name ?? tcf('cloudflare.zt.apps.title')}>
        {detail ? (
          <div className="flex flex-col gap-3 text-[length:var(--text-12-5)]">
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.zt.id')}</dt><dd className="break-all font-mono">{detail.id}</dd></div>
              <div><dt className="text-[var(--text-tertiary)]">{tcf('cloudflare.zt.apps.domain')}</dt><dd className="break-all font-mono">{detail.domain}</dd></div>
            </dl>
            <div>
              <p className="mb-1 font-medium">{tcf('cloudflare.zt.apps.policies')}</p>
              {policyError ? <PanelError message={policyError} onRetry={() => void openDetail(detail)} /> : policies === null ? <LoadingBlock /> : policies.length === 0 ? (
                <PanelEmpty>{tcf('cloudflare.zt.apps.no_policies')}</PanelEmpty>
              ) : (
                <ul className="flex flex-col gap-1">
                  {policies.map((policy) => (
                    <li key={policy.id} className="flex justify-between rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2 py-1">
                      <span>{policy.name}</span><span className="text-[var(--text-tertiary)]">{policy.decision}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </Panel>
  )
}

