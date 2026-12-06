/**
 * WAF managed rules: deploy a Cloudflare managed ruleset into the zone's managed phase and edit the
 * execute rule's overrides.
 *
 * The panel speaks the three override levels Cloudflare offers (whole ruleset, category, individual
 * rule) but only draws the whole-ruleset action/enabled switches and rule-level rows; a category
 * override authored elsewhere is preserved because the server merges before writing.
 */
import { useState } from 'react'
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  dnsApi,
  type WafManagedDeployment,
  type WafManagedOverrides,
  type WafManagedRuleset,
  type WafRuleOverride,
  type ZoneHint,
} from '../../api/dns'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { usePanelLoad } from './use-panel-load'

const OVERRIDE_ACTIONS = ['block', 'challenge', 'js_challenge', 'managed_challenge', 'log', 'skip']

interface EditorState {
  rulesetId: string
  name: string
  description: string
  enabled: boolean
  action: string
  blanketEnabled: string
  rules: WafRuleOverride[]
}

export function WafManagedPanel({
  domain,
  hint,
  readOnly,
}: {
  domain: string
  hint?: ZoneHint
  readOnly: boolean
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = usePanelLoad(
    () => dnsApi.getWafManaged(domain, hint),
    `${domain}:waf-managed`,
  )
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [busy, setBusy] = useState(false)

  function openDeploy(ruleset: WafManagedRuleset): void {
    setEditor({
      rulesetId: ruleset.id,
      name: ruleset.name || ruleset.id,
      description: '',
      enabled: true,
      action: '',
      blanketEnabled: '',
      rules: [],
    })
  }

  function openEdit(deployment: WafManagedDeployment, ruleset?: WafManagedRuleset): void {
    const overrides = deployment.overrides ?? {}
    setEditor({
      rulesetId: deployment.rulesetId,
      name: ruleset?.name || deployment.rulesetId,
      description: deployment.description,
      enabled: deployment.enabled,
      action: overrides.action ?? '',
      blanketEnabled: overrides.enabled === undefined ? '' : overrides.enabled ? 'true' : 'false',
      rules: (overrides.rules ?? []).map((rule) => ({ ...rule })),
    })
  }

  async function save(): Promise<void> {
    if (!editor || busy) return
    setBusy(true)
    try {
      const overrides: WafManagedOverrides = {}
      if (editor.action) overrides.action = editor.action
      if (editor.blanketEnabled) overrides.enabled = editor.blanketEnabled === 'true'
      const rules = editor.rules
        .filter((rule) => rule.id.trim() !== '')
        .map((rule) => ({
          id: rule.id.trim(),
          ...(rule.action ? { action: rule.action } : {}),
          ...(rule.enabled === undefined ? {} : { enabled: rule.enabled }),
          ...(rule.score_threshold === undefined ? {} : { score_threshold: rule.score_threshold }),
        }))
      if (rules.length > 0) overrides.rules = rules
      await dnsApi.deployWafManaged(domain, {
        rulesetId: editor.rulesetId,
        enabled: editor.enabled,
        ...(editor.description.trim() ? { description: editor.description.trim() } : {}),
        ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
      }, hint)
      toast({ title: t('cloudflare.dns.waf_saved'), tone: 'success' })
      setEditor(null)
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function remove(deployment: WafManagedDeployment, name: string): Promise<void> {
    const ok = await confirm({
      title: t('cloudflare.dns.waf_remove'),
      description: t('cloudflare.dns.waf_remove_confirm', { name }),
      confirmLabel: t('cloudflare.dns.waf_remove'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await dnsApi.removeWafManaged(domain, deployment.rulesetId, hint)
      toast({ title: t('cloudflare.dns.waf_removed'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function updateRule(index: number, patch: Partial<WafRuleOverride>): void {
    setEditor((current) => current && {
      ...current,
      rules: current.rules.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)),
    })
  }

  function addRule(): void {
    setEditor((current) => current && {
      ...current,
      rules: [...current.rules, { id: '', action: '', enabled: true }],
    })
  }

  if (loading) return <LoadingBlock />
  if (error || !data) return <PanelError message={error ?? '—'} onRetry={reload} />

  const nameFor = (rulesetId: string): string => {
    const match = data.available.find((ruleset) => ruleset.id === rulesetId)
    return match?.name || rulesetId
  }
  const deployedIds = new Set(data.deployed.map((deployment) => deployment.rulesetId))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('cloudflare.dns.waf_title')}
        </h3>
        <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={reload}>
          {uiT('common.refresh')}
        </Button>
      </div>
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.dns.waf_hint')}</p>

      <Panel title={t('cloudflare.dns.waf_deployed')} bodyClassName="p-0">
        {data.deployed.length === 0 ? <PanelEmpty>{t('cloudflare.dns.waf_none_deployed')}</PanelEmpty> : (
          <TableScroll label={t('cloudflare.dns.waf_deployed')}>
            <Table>
              <THead><Tr>
                <Th>{t('cloudflare.dns.waf_ruleset')}</Th>
                <Th>{t('cloudflare.dns.waf_action')}</Th>
                <Th>{t('cloudflare.dns.waf_enabled')}</Th>
                <Th>{t('cloudflare.dns.waf_rule_overrides')}</Th>
                <Th>{t('cloudflare.tunnels.table.actions')}</Th>
              </Tr></THead>
              <TBody>
                {data.deployed.map((deployment) => (
                  <Tr key={deployment.rulesetId}>
                    <Td>{nameFor(deployment.rulesetId)}</Td>
                    <Td>{deployment.action || t('cloudflare.dns.waf_inherit')}</Td>
                    <Td>
                      <Badge tone={deployment.enabled ? 'success' : 'neutral'}>
                        {deployment.enabled ? t('cloudflare.dns.waf_enabled_on') : t('cloudflare.dns.waf_enabled_off')}
                      </Badge>
                    </Td>
                    <Td>{deployment.overrides?.rules?.length ?? 0}</Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        <IconButton
                          label={uiT('common.edit')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => openEdit(deployment)}
                        >
                          <Pencil size={13} />
                        </IconButton>
                        <IconButton
                          label={t('cloudflare.dns.waf_remove')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => void remove(deployment, nameFor(deployment.rulesetId))}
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

      <Panel title={t('cloudflare.dns.waf_available')} bodyClassName="p-0">
        {data.available.length === 0 ? <PanelEmpty>{t('cloudflare.dns.waf_none_available')}</PanelEmpty> : (
          <TableScroll label={t('cloudflare.dns.waf_available')}>
            <Table>
              <THead><Tr>
                <Th>{t('cloudflare.dns.waf_ruleset')}</Th>
                <Th>{t('cloudflare.dns.waf_description')}</Th>
                <Th>{t('cloudflare.dns.waf_version')}</Th>
                <Th>{t('cloudflare.tunnels.table.actions')}</Th>
              </Tr></THead>
              <TBody>
                {data.available.map((ruleset) => (
                  <Tr key={ruleset.id}>
                    <Td>{ruleset.name || ruleset.id}</Td>
                    <Td className="max-w-96 truncate text-[var(--text-secondary)]">{ruleset.description || '—'}</Td>
                    <Td>{ruleset.version || '—'}</Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        {deployedIds.has(ruleset.id) ? (
                          <IconButton
                            label={uiT('common.edit')}
                            size="xs"
                            disabled={readOnly || busy}
                            onClick={() => {
                              const deployment = data.deployed.find((item) => item.rulesetId === ruleset.id)
                              if (deployment) openEdit(deployment, ruleset)
                            }}
                          >
                            <Pencil size={13} />
                          </IconButton>
                        ) : (
                          <Button size="sm" variant="secondary" icon={<Plus size={13} />} disabled={readOnly} onClick={() => openDeploy(ruleset)}>
                            {t('cloudflare.dns.waf_deploy')}
                          </Button>
                        )}
                      </div>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Modal
        open={editor !== null}
        onClose={() => setEditor(null)}
        title={t('cloudflare.dns.waf_editor_title', { name: editor?.name ?? '' })}
        width={760}
        dismissible={!busy}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditor(null)} disabled={busy}>{uiT('common.cancel')}</Button>
            <Button loading={busy} onClick={() => void save()}>{t('cloudflare.dns.waf_save')}</Button>
          </div>
        )}
      >
        {editor ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t('cloudflare.dns.waf_action')} hint={t('cloudflare.dns.waf_inherit_hint')}>
                <SelectMenu
                  label={t('cloudflare.dns.waf_action')}
                  value={editor.action}
                  options={[
                    { value: '', label: t('cloudflare.dns.waf_inherit') },
                    ...OVERRIDE_ACTIONS.map((action) => ({ value: action, label: action })),
                  ]}
                  onChange={(action) => setEditor((current) => current && { ...current, action })}
                />
              </Field>
              <Field label={t('cloudflare.dns.waf_enabled')}>
                <SelectMenu
                  label={t('cloudflare.dns.waf_enabled')}
                  value={editor.blanketEnabled}
                  options={[
                    { value: '', label: t('cloudflare.dns.waf_inherit') },
                    { value: 'true', label: t('cloudflare.dns.waf_enabled_on') },
                    { value: 'false', label: t('cloudflare.dns.waf_enabled_off') },
                  ]}
                  onChange={(blanketEnabled) => setEditor((current) => current && { ...current, blanketEnabled })}
                />
              </Field>
              <Field label={t('cloudflare.dns.waf_description')}>
                <Input
                  value={editor.description}
                  maxLength={256}
                  onChange={(event) => setEditor((current) => current && { ...current, description: event.target.value })}
                />
              </Field>
              <Field label={t('cloudflare.dns.waf_deployment_enabled')}>
                <SelectMenu
                  label={t('cloudflare.dns.waf_deployment_enabled')}
                  value={editor.enabled ? 'true' : 'false'}
                  options={[
                    { value: 'true', label: t('cloudflare.dns.waf_enabled_on') },
                    { value: 'false', label: t('cloudflare.dns.waf_enabled_off') },
                  ]}
                  onChange={(next) => setEditor((current) => current && { ...current, enabled: next === 'true' })}
                />
              </Field>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{t('cloudflare.dns.waf_rule_overrides')}</p>
                <Button size="sm" variant="secondary" icon={<Plus size={13} />} onClick={addRule}>
                  {t('cloudflare.dns.waf_add_override')}
                </Button>
              </div>
              <p className="mb-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('cloudflare.dns.waf_override_hint')}</p>
              {editor.rules.length === 0 ? (
                <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.dns.waf_no_overrides')}</p>
              ) : (
                <ul className="space-y-2">
                  {editor.rules.map((rule, index) => (
                    <li key={`${rule.id}-${index}`} className="flex flex-wrap items-end gap-2">
                      <div className="min-w-48 flex-1">
                        <Field label={t('cloudflare.dns.waf_rule_id')}>
                          <Input
                            value={rule.id}
                            className="font-mono text-[length:var(--text-11)]"
                            onChange={(event) => updateRule(index, { id: event.target.value })}
                          />
                        </Field>
                      </div>
                      <div className="w-40">
                        <Field label={t('cloudflare.dns.waf_action')}>
                          <SelectMenu
                            label={t('cloudflare.dns.waf_action')}
                            value={rule.action ?? ''}
                            options={[
                              { value: '', label: t('cloudflare.dns.waf_inherit') },
                              ...OVERRIDE_ACTIONS.map((action) => ({ value: action, label: action })),
                            ]}
                            onChange={(action) => updateRule(index, { action: action || undefined })}
                          />
                        </Field>
                      </div>
                      <div className="w-36">
                        <Field label={t('cloudflare.dns.waf_enabled')}>
                          <SelectMenu
                            label={t('cloudflare.dns.waf_enabled')}
                            value={rule.enabled === undefined ? '' : rule.enabled ? 'true' : 'false'}
                            options={[
                              { value: '', label: t('cloudflare.dns.waf_inherit') },
                              { value: 'true', label: t('cloudflare.dns.waf_enabled_on') },
                              { value: 'false', label: t('cloudflare.dns.waf_enabled_off') },
                            ]}
                            onChange={(next) => updateRule(index, {
                              enabled: next === '' ? undefined : next === 'true',
                            })}
                          />
                        </Field>
                      </div>
                      <IconButton
                        label={uiT('common.delete')}
                        size="sm"
                        onClick={() => setEditor((current) => current && ({
                          ...current,
                          rules: current.rules.filter((_, position) => position !== index),
                        }))}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}
