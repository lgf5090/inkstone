/**
 * Legacy Page Rules: list, create, toggle and delete.
 *
 * Creation exposes the subset of actions the form can explain: force HTTPS, an SSL mode, a cache
 * level, or one forwarding redirect. Cloudflare forbids mixing a redirect with setting actions, so
 * the form shows one group at a time. Every write reloads the list rather than patching local state.
 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  dnsSecurityApi,
  type PageRule,
  type PageRuleInput,
  type PageRuleOperator,
} from '../../api/dns-security'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { PanelError } from './PanelError'
import { usePanelLoad } from './use-panel-load'

const SSL_OPTIONS: Array<{ value: PageRuleInput['ssl']; label: string }> = [
  { value: '', label: '—' },
  { value: 'off', label: 'Off' },
  { value: 'flexible', label: 'Flexible' },
  { value: 'full', label: 'Full' },
  { value: 'strict', label: 'Strict' },
]

const CACHE_OPTIONS: Array<{ value: PageRuleInput['cacheLevel']; label: string }> = [
  { value: '', label: '—' },
  { value: 'bypass', label: 'Bypass' },
  { value: 'basic', label: 'Basic' },
  { value: 'simplified', label: 'Simplified' },
  { value: 'aggressive', label: 'Aggressive' },
]

const FORWARD_CODES = ['301', '302', '307', '308']

export function PageRulesPanel({ domain }: { domain: string }) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const { data, loading, error, reload } = usePanelLoad(() => dnsSecurityApi.listPageRules(domain), domain)
  const [busy, setBusy] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [target, setTarget] = useState('')
  const [operator, setOperator] = useState<PageRuleOperator>('matches')
  const [alwaysHttps, setAlwaysHttps] = useState(false)
  const [ssl, setSsl] = useState<PageRuleInput['ssl']>('')
  const [cacheLevel, setCacheLevel] = useState<PageRuleInput['cacheLevel']>('')
  const [forwardUrl, setForwardUrl] = useState('')
  const [forwardCode, setForwardCode] = useState('301')
  const rules = data?.pageRules ?? []

  function resetDraft(): void {
    setTarget('')
    setOperator('matches')
    setAlwaysHttps(false)
    setSsl('')
    setCacheLevel('')
    setForwardUrl('')
    setForwardCode('301')
  }

  async function create(): Promise<void> {
    if (saving) return
    setSaving(true)
    try {
      await dnsSecurityApi.createPageRule(domain, {
        target: target.trim(),
        operator,
        alwaysUseHttps: alwaysHttps,
        ssl,
        cacheLevel,
        forwardingUrl: forwardUrl.trim()
          ? { url: forwardUrl.trim(), statusCode: Number(forwardCode) }
          : null,
      })
      toast({ title: t('cloudflare.dns.msg.page_rule_created'), tone: 'success' })
      setCreateOpen(false)
      resetDraft()
      reload()
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  async function toggle(rule: PageRule): Promise<void> {
    setBusy(rule.id)
    try {
      const status = rule.status === 'active' ? 'disabled' : 'active'
      await dnsSecurityApi.updatePageRuleStatus(domain, rule.id, status)
      toast({ title: t('cloudflare.dns.msg.page_rule_updated'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: t('cloudflare.dns.msg.update_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  async function remove(rule: PageRule): Promise<void> {
    const ok = await confirm({
      title: t('cloudflare.dns.msg.delete_confirm'),
      description: rule.target || rule.id,
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(rule.id)
    try {
      await dnsSecurityApi.deletePageRule(domain, rule.id)
      toast({ title: t('cloudflare.dns.msg.page_rule_deleted'), tone: 'success' })
      reload()
    } catch (reason) {
      toast({ title: t('cloudflare.dns.msg.delete_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }

  if (loading && !data) return <LoadingBlock />
  if (error && !data) return <PanelError message={error} onRetry={reload} />

  const forwarding = Boolean(forwardUrl.trim())
  const hasSettingAction = alwaysHttps || Boolean(ssl) || Boolean(cacheLevel)

  return (
    <div className="space-y-3">
      {error && <PanelError message={error} onRetry={reload} />}
      <div className="flex justify-end">
        <Button size="sm" icon={<Plus size={13} />} onClick={() => setCreateOpen(true)}>
          {t('cloudflare.dns.page_rule_create')}
        </Button>
      </div>
      {rules.length === 0 ? (
        <Empty compact title={t('cloudflare.dns.no_page_rules')} />
      ) : (
        <TableScroll label={t('cloudflare.dns.page_rules')}>
          <Table>
            <THead>
              <Tr>
                <Th>{t('cloudflare.dns.page_rule_target')}</Th>
                <Th>{t('cloudflare.dns.page_rule_actions')}</Th>
                <Th>{t('cloudflare.dns.status')}</Th>
                <Th>{t('cloudflare.tunnels.table.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {rules.map((rule) => {
                const active = rule.status === 'active'
                return (
                  <Tr key={rule.id}>
                    <Td className="max-w-80 truncate font-mono text-[length:var(--text-11-5)]" title={rule.target}>
                      {rule.target || '—'}
                    </Td>
                    <Td className="text-[var(--text-secondary)]">{rule.action_ids.join(' · ') || '—'}</Td>
                    <Td>
                      <Badge tone={active ? 'success' : 'neutral'}>
                        {active ? t('cloudflare.dns.status_active') : t('cloudflare.dns.status_paused')}
                      </Badge>
                    </Td>
                    <Td>
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busy === rule.id}
                          onClick={() => void toggle(rule)}
                        >
                          {active ? t('cloudflare.dns.disable') : t('cloudflare.dns.enable')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy === rule.id}
                          onClick={() => void remove(rule)}
                        >
                          {uiT('common.delete')}
                        </Button>
                      </div>
                    </Td>
                  </Tr>
                )
              })}
            </TBody>
          </Table>
        </TableScroll>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={t('cloudflare.dns.page_rule_create_title')}
        width={560}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={saving}>
              {uiT('common.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!target.trim() || (!forwarding && !hasSettingAction)}
              onClick={() => void create()}
            >
              {t('cloudflare.dns.page_rule_create')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.dns.page_rule_target_value')} required>
            <Input
              value={target}
              placeholder={t('cloudflare.dns.page_rule_target_placeholder')}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setTarget(event.target.value)}
            />
          </Field>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('cloudflare.dns.page_rule_operator')}
            </p>
            <SelectMenu
              label={t('cloudflare.dns.page_rule_operator')}
              value={operator}
              options={(['equals', 'contains', 'matches', 'starts_with', 'ends_with'] as const).map((value) => ({
                value,
                label: t(`cloudflare.dns.page_rule_operator.${value}`),
              }))}
              onChange={(value) => setOperator(value as PageRuleOperator)}
            />
          </div>
          <Field label={t('cloudflare.dns.page_rule_forward_url')}>
            <Input
              value={forwardUrl}
              placeholder="https://example.com/new"
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setForwardUrl(event.target.value)}
            />
          </Field>
          {forwarding ? (
            <div className="space-y-2">
              <div className="w-40">
                <SelectMenu
                  label={t('cloudflare.dns.page_rule_forward_code')}
                  value={forwardCode}
                  options={FORWARD_CODES.map((value) => ({ value, label: value }))}
                  onChange={setForwardCode}
                />
              </div>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('cloudflare.dns.page_rule_forward_hint')}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <Checkbox
                checked={alwaysHttps}
                label={t('cloudflare.dns.page_rule_always_https')}
                onChange={setAlwaysHttps}
              />
              <div className="flex flex-wrap gap-3">
                <div className="w-44">
                  <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                    {t('cloudflare.dns.page_rule_ssl')}
                  </p>
                  <SelectMenu
                    label={t('cloudflare.dns.page_rule_ssl')}
                    value={ssl}
                    options={SSL_OPTIONS.map((option) => ({
                      value: option.value,
                      label: option.value ? option.label : t('cloudflare.dns.page_rule_unchanged'),
                    }))}
                    onChange={(value) => setSsl(value as PageRuleInput['ssl'])}
                  />
                </div>
                <div className="w-44">
                  <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                    {t('cloudflare.dns.page_rule_cache_level')}
                  </p>
                  <SelectMenu
                    label={t('cloudflare.dns.page_rule_cache_level')}
                    value={cacheLevel}
                    options={CACHE_OPTIONS.map((option) => ({
                      value: option.value,
                      label: option.value ? option.label : t('cloudflare.dns.page_rule_unchanged'),
                    }))}
                    onChange={(value) => setCacheLevel(value as PageRuleInput['cacheLevel'])}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  )
}
