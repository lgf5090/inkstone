/**
 * Email Routing: routing settings, catch-all rule, address destinations and per-zone rules.
 */
import { useEffect, useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { Field, Input, Switch } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  networkApi,
  type EmailRoutingResponse,
  type EmailRoutingRule,
  type EmailSuppression,
} from '../../api/network'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { BadgeForEnabled, useNetworkLoad } from './shared'

export function EmailRoutingPanel({ accountId, zoneId, readOnly }: { accountId: string; zoneId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = useNetworkLoad(
    () => networkApi.emailRouting(accountId, zoneId),
    `${accountId}:${zoneId}:email`,
  )
  const [busy, setBusy] = useState(false)
  const [ruleOpen, setRuleOpen] = useState(false)
  const [ruleName, setRuleName] = useState('')
  const [recipient, setRecipient] = useState('')
  const [action, setAction] = useState<'drop' | 'forward'>('drop')
  const [destination, setDestination] = useState('')
  const [addressOpen, setAddressOpen] = useState(false)
  const [addressEmail, setAddressEmail] = useState('')
  const [editingRule, setEditingRule] = useState<EmailRoutingRule | null>(null)
  const [ruleEnabled, setRuleEnabled] = useState(true)
  const [catchAllOpen, setCatchAllOpen] = useState(false)
  const [catchName, setCatchName] = useState('')
  const [catchAction, setCatchAction] = useState<'drop' | 'forward'>('drop')
  const [catchDestination, setCatchDestination] = useState('')
  const [catchEnabled, setCatchEnabled] = useState(false)
  const [suppressions, setSuppressions] = useState<EmailSuppression[]>([])
  const [suppSupported, setSuppSupported] = useState(true)
  const [suppReason, setSuppReason] = useState('')
  const [suppNonce, setSuppNonce] = useState(0)
  const [suppEmail, setSuppEmail] = useState('')
  const [suppNote, setSuppNote] = useState('')

  useEffect(() => {
    let cancelled = false
    networkApi.emailSuppressions(accountId)
      .then((body) => {
        if (cancelled) return
        setSuppSupported(body.supported)
        setSuppReason(body.reason ?? '')
        setSuppressions(body.suppressions)
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setSuppSupported(false)
          setSuppReason(cfErrorText(reason))
        }
      })
    return () => { cancelled = true }
  }, [accountId, suppNonce])

  async function toggleRouting(next: boolean): Promise<void> {
    const ok = await confirm({
      title: next ? tcf('cloudflare.network.email.enable') : tcf('cloudflare.network.email.disable'),
      description: next ? tcf('cloudflare.network.email.enable_confirm') : tcf('cloudflare.network.email.disable_confirm'),
      confirmLabel: next ? tcf('cloudflare.network.email.enable') : tcf('cloudflare.network.email.disable'),
      cancelLabel: uiT('common.cancel'),
      tone: next ? 'default' : 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.setEmailRoutingEnabled(accountId, zoneId, next)
      toast({
        title: next ? tcf('cloudflare.network.email.enable') : tcf('cloudflare.network.email.disable'),
        tone: 'success',
      })
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function openCreateRule(): void {
    setEditingRule(null)
    setRuleName('')
    setRecipient('')
    setAction('drop')
    setDestination('')
    setRuleEnabled(true)
    setRuleOpen(true)
  }

  function openEditRule(rule: EmailRoutingRule): void {
    const action = rule.actions[0]
    setEditingRule(rule)
    setRuleName(rule.name)
    setRecipient(rule.matchers[0]?.value ?? '')
    setAction(action?.type === 'forward' ? 'forward' : 'drop')
    setDestination(action?.value[0] ?? '')
    setRuleEnabled(rule.enabled)
    setRuleOpen(true)
  }

  async function saveRule(): Promise<void> {
    setBusy(true)
    try {
      const input = {
        name: ruleName.trim(),
        enabled: ruleEnabled,
        recipient: recipient.trim(),
        action,
        ...(action === 'forward' ? { destination: destination.trim() } : {}),
      }
      if (editingRule) await networkApi.updateEmailRule(accountId, zoneId, editingRule.id, input)
      else await networkApi.createEmailRule(accountId, zoneId, input)
      toast({
        title: editingRule ? tcf('cloudflare.network.email.rule_updated') : tcf('cloudflare.network.created'),
        tone: 'success',
      })
      setRuleOpen(false)
      setEditingRule(null)
      setRecipient('')
      setDestination('')
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function openCatchAll(rule: EmailRoutingResponse['catchAll']): void {
    const catchActionValue = rule.actions[0]
    setCatchName(rule.name)
    setCatchAction(catchActionValue?.type === 'forward' ? 'forward' : 'drop')
    setCatchDestination(catchActionValue?.value[0] ?? '')
    setCatchEnabled(rule.enabled)
    setCatchAllOpen(true)
  }

  async function saveCatchAll(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.updateEmailCatchAll(accountId, zoneId, {
        name: catchName,
        enabled: catchEnabled,
        action: catchAction,
        ...(catchAction === 'forward' ? { destination: catchDestination.trim() } : {}),
      })
      toast({ title: tcf('cloudflare.network.email.catch_all_saved'), tone: 'success' })
      setCatchAllOpen(false)
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function resendAddress(addressId: string): Promise<void> {
    setBusy(true)
    try {
      await networkApi.resendEmailAddress(accountId, addressId)
      toast({ title: tcf('cloudflare.network.email.verification_resent'), tone: 'success' })
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function addSuppression(): Promise<void> {
    if (!suppEmail.trim()) return
    setBusy(true)
    try {
      await networkApi.createEmailSuppression(accountId, suppEmail.trim(), suppNote.trim())
      toast({ title: tcf('cloudflare.network.email.suppression_added'), tone: 'success' })
      setSuppEmail('')
      setSuppNote('')
      setSuppNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeSuppression(suppression: EmailSuppression): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.email.suppression_delete_confirm', { email: suppression.email }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteEmailSuppression(accountId, suppression.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setSuppNonce((value) => value + 1)
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function createAddress(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.createEmailAddress(accountId, addressEmail.trim())
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setAddressOpen(false)
      setAddressEmail('')
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeRule(ruleId: string, name: string): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: name || ruleId }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteEmailRule(accountId, zoneId, ruleId)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeAddress(addressId: string, email: string): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: email }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteEmailAddress(accountId, addressId)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      reload()
    } catch (failure) {
      toast({ title: cfErrorText(failure), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (!zoneId) return <Empty compact title={tcf('cloudflare.network.select_zone')} />
  if (loading) return <LoadingBlock />
  if (error || !data) return <PanelError message={error ?? '—'} onRetry={reload} />

  const routing = data as EmailRoutingResponse
  return (
    <div className="space-y-3">
      <Panel
        title={tcf('cloudflare.network.email.settings')}
        actions={(
          <Button
            size="sm"
            variant={routing.settings.enabled ? 'danger' : 'primary'}
            loading={busy}
            disabled={readOnly}
            onClick={() => { void toggleRouting(!routing.settings.enabled) }}
          >
            {routing.settings.enabled
              ? tcf('cloudflare.network.email.disable')
              : tcf('cloudflare.network.email.enable')}
          </Button>
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <BadgeForEnabled enabled={routing.settings.enabled} />
          <Badge tone="neutral">{routing.settings.status || '—'}</Badge>
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{routing.zoneName}</span>
        </div>
      </Panel>
      <Panel
        title={tcf('cloudflare.network.email.catch_all')}
        actions={(
          <Button
            size="sm"
            variant="secondary"
            disabled={readOnly}
            onClick={() => openCatchAll(routing.catchAll)}
          >
            {tcf('cloudflare.network.email.edit_catch_all')}
          </Button>
        )}
      >
        <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-12)]">
          <BadgeForEnabled enabled={routing.catchAll.enabled} />
          <span className="text-[var(--text-secondary)]">
            {routing.catchAll.actions[0]?.type || tcf('cloudflare.network.email.action_drop')}
            {routing.catchAll.actions[0]?.value.length
              ? ` → ${routing.catchAll.actions[0].value.join(', ')}`
              : ''}
          </span>
        </div>
      </Panel>
      <Panel
        title={tcf('cloudflare.network.email.rules')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly}
            onClick={openCreateRule}
          >
            {tcf('cloudflare.network.email.add_rule')}
          </Button>
        )}
      >
        {routing.rules.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.email.no_rules')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.email.rules')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.email.name')}</Th>
                <Th>{tcf('cloudflare.network.email.matchers')}</Th>
                <Th>{tcf('cloudflare.network.email.actions')}</Th>
                <Th>{tcf('cloudflare.network.status')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {routing.rules.map((rule) => (
                  <Tr key={rule.id}>
                    <Td className="font-medium">{rule.name || rule.id}</Td>
                    <Td className="max-w-64 truncate text-[var(--text-secondary)]">
                      {rule.matchers.map((matcher) => `${matcher.type}:${matcher.field}:${matcher.value}`).join(' · ') || '—'}
                    </Td>
                    <Td className="max-w-56 truncate text-[var(--text-secondary)]">
                      {rule.actions.map((action) => `${action.type}${action.value.length ? `: ${action.value.join(', ')}` : ''}`).join(' · ') || '—'}
                    </Td>
                    <Td><BadgeForEnabled enabled={rule.enabled} /></Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        <IconButton
                          label={uiT('common.edit')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => openEditRule(rule)}
                        >
                          <Pencil size={13} />
                        </IconButton>
                        <IconButton
                          label={uiT('common.delete')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => { void removeRule(rule.id, rule.name) }}
                        >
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
      </Panel>
      <Panel
        title={tcf('cloudflare.network.email.destinations')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly}
            onClick={() => setAddressOpen(true)}
          >
            {tcf('cloudflare.network.email.add_address')}
          </Button>
        )}
      >
        {routing.addresses.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.email.no_destinations')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.email.destinations')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.email.address')}</Th>
                <Th>{tcf('cloudflare.network.email.verified')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {routing.addresses.map((address) => (
                  <Tr key={address.id}>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{address.email}</Td>
                    <Td><BadgeForEnabled enabled={address.verified} /></Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        {!address.verified ? (
                          <IconButton
                            label={tcf('cloudflare.network.email.resend_verification')}
                            size="xs"
                            disabled={readOnly || busy}
                            onClick={() => { void resendAddress(address.id) }}
                          >
                            <RefreshCw size={13} />
                          </IconButton>
                        ) : null}
                        <IconButton
                          label={uiT('common.delete')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => { void removeAddress(address.id, address.email) }}
                        >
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
      </Panel>

      <Panel
        title={tcf('cloudflare.network.email.suppressions')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<RefreshCw size={13} />}
            onClick={() => setSuppNonce((value) => value + 1)}
          >
            {uiT('common.refresh')}
          </Button>
        )}
      >
        <div className="border-b border-[var(--border-subtle)] p-3">
          <p className="mb-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {tcf('cloudflare.network.email.suppressions_hint')}
          </p>
          {suppSupported ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-56">
                <Field label={tcf('cloudflare.network.email')}>
                  <Input
                    value={suppEmail}
                    onChange={(event) => setSuppEmail(event.target.value)}
                    placeholder={tcf('cloudflare.network.email.address_placeholder')}
                    disabled={readOnly}
                  />
                </Field>
              </div>
              <div className="min-w-48 flex-1">
                <Field label={tcf('cloudflare.network.email.suppression_note')}>
                  <Input value={suppNote} onChange={(event) => setSuppNote(event.target.value)} disabled={readOnly} maxLength={256} />
                </Field>
              </div>
              <Button
                size="sm"
                variant="primary"
                loading={busy}
                disabled={readOnly || !suppEmail.trim()}
                onClick={() => void addSuppression()}
              >
                {tcf('cloudflare.network.email.add_suppression')}
              </Button>
            </div>
          ) : (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {tcf('cloudflare.network.email.suppressions_unsupported', { reason: suppReason || '—' })}
            </p>
          )}
        </div>
        {suppSupported && (suppressions.length === 0 ? (
          <PanelEmpty>{tcf('cloudflare.network.email.no_suppressions')}</PanelEmpty>
        ) : (
          <TableScroll label={tcf('cloudflare.network.email.suppressions')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.email.address')}</Th>
                <Th>{tcf('cloudflare.network.email.suppression_reason')}</Th>
                <Th>{tcf('cloudflare.network.email.suppression_note')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {suppressions.map((suppression) => (
                  <Tr key={suppression.id}>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{suppression.email}</Td>
                    <Td><Badge tone="neutral">{suppression.reason || '—'}</Badge></Td>
                    <Td className="max-w-64 truncate text-[var(--text-secondary)]">{suppression.note || '—'}</Td>
                    <Td>
                      <IconButton
                        label={uiT('common.delete')}
                        size="xs"
                        disabled={readOnly || busy || suppression.readOnly}
                        onClick={() => { void removeSuppression(suppression) }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        ))}
      </Panel>

      <Modal
        open={ruleOpen}
        onClose={() => setRuleOpen(false)}
        title={editingRule ? tcf('cloudflare.network.email.edit_rule') : tcf('cloudflare.network.email.add_rule')}
        width={560}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setRuleOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!recipient.trim() || (action === 'forward' && !destination.trim())}
              onClick={() => { void saveRule() }}
            >
              {editingRule ? uiT('common.save') : tcf('cloudflare.network.email.add_rule')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.email.rule_name')}>
            <Input value={ruleName} onChange={(event) => setRuleName(event.target.value)} />
          </Field>
          <Field label={tcf('cloudflare.network.email.recipient')}>
            <Input
              value={recipient}
              placeholder={tcf('cloudflare.network.email.recipient_placeholder')}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setRecipient(event.target.value)}
            />
          </Field>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.email.action')}
            </p>
            <SelectMenu
              label={tcf('cloudflare.network.email.action')}
              value={action}
              options={[
                { value: 'drop', label: tcf('cloudflare.network.email.action_drop') },
                { value: 'forward', label: tcf('cloudflare.network.email.action_forward') },
              ]}
              onChange={setAction}
            />
          </div>
          {action === 'forward' ? (
            <Field label={tcf('cloudflare.network.email.destination')}>
              <Input
                value={destination}
                className="font-mono text-[length:var(--text-11-5)]"
                onChange={(event) => setDestination(event.target.value)}
              />
            </Field>
          ) : null}
          <div className="flex items-center gap-2">
            <Switch checked={ruleEnabled} onChange={setRuleEnabled} label={tcf('cloudflare.network.email.rule_enabled')} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {tcf('cloudflare.network.email.rule_enabled')}
            </span>
          </div>
        </div>
      </Modal>

      <Modal
        open={catchAllOpen}
        onClose={() => setCatchAllOpen(false)}
        title={tcf('cloudflare.network.email.edit_catch_all')}
        width={520}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setCatchAllOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={catchAction === 'forward' && !catchDestination.trim()}
              onClick={() => { void saveCatchAll() }}
            >
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.email.rule_name')}>
            <Input value={catchName} onChange={(event) => setCatchName(event.target.value)} maxLength={256} />
          </Field>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.email.action')}
            </p>
            <SelectMenu
              label={tcf('cloudflare.network.email.action')}
              value={catchAction}
              options={[
                { value: 'drop', label: tcf('cloudflare.network.email.action_drop') },
                { value: 'forward', label: tcf('cloudflare.network.email.action_forward') },
              ]}
              onChange={setCatchAction}
            />
          </div>
          {catchAction === 'forward' ? (
            <Field label={tcf('cloudflare.network.email.destination')}>
              <Input
                value={catchDestination}
                className="font-mono text-[length:var(--text-11-5)]"
                onChange={(event) => setCatchDestination(event.target.value)}
              />
            </Field>
          ) : null}
          <div className="flex items-center gap-2">
            <Switch checked={catchEnabled} onChange={setCatchEnabled} label={tcf('cloudflare.network.email.rule_enabled')} />
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
              {tcf('cloudflare.network.email.rule_enabled')}
            </span>
          </div>
        </div>
      </Modal>

      <Modal
        open={addressOpen}
        onClose={() => setAddressOpen(false)}
        title={tcf('cloudflare.network.email.add_address')}
        width={460}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAddressOpen(false)}>{uiT('common.cancel')}</Button>
            <Button variant="primary" loading={busy} disabled={!addressEmail.trim()} onClick={() => { void createAddress() }}>
              {tcf('cloudflare.network.email.add_address')}
            </Button>
          </>
        )}
      >
        <Field label={tcf('cloudflare.network.email.address')}>
          <Input
            value={addressEmail}
            className="font-mono text-[length:var(--text-11-5)]"
            onChange={(event) => setAddressEmail(event.target.value)}
          />
        </Field>
      </Modal>
    </div>
  )
}
