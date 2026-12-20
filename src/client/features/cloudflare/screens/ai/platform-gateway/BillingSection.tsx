/**
 * AI Gateway billing: legacy spending limit and the per-window spend rules.
 */
import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { LoadingBlock } from '../../../../../components/feedback'
import { Field, Input, Switch } from '../../../../../components/form'
import { confirm } from '../../../../../components/overlay'
import { Badge, Button } from '../../../../../components/primitives'
import { SelectMenu } from '../../../../../components/select-menu'
import {
  aiGatewayPlatformApi,
  type PlatformGateway,
  type PlatformSpendLimits,
  type PlatformSpendingLimit,
} from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { useUi } from '../../../../../store/ui'
import { AiEmpty, AiError, AiPanel } from '../AiPanel'
import { permissionText } from './shared'

interface SpendRuleDraft {
  id?: string
  limit: string
  window: string
  technique: 'fixed' | 'sliding'
}

function draftFromLimits(limits: PlatformSpendLimits | null | undefined): SpendRuleDraft[] {
  return (limits?.rules ?? []).map((rule) => ({
    ...(rule.id ? { id: rule.id } : {}),
    limit: String(rule.limit),
    window: String(rule.window),
    technique: rule.technique ?? 'fixed',
  }))
}

export function BillingSection({ accountId, gateway, onChanged }: { accountId: string; gateway: PlatformGateway; onChanged: () => void }) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)

  const [legacy, setLegacy] = useState<PlatformSpendingLimit | null>(null)
  const [legacyLoading, setLegacyLoading] = useState(false)
  const [legacyError, setLegacyError] = useState<string | null>(null)
  const [legacyReload, setLegacyReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [enabled, setEnabled] = useState(Boolean(gateway.spend_limits?.enabled))
  const [rules, setRules] = useState<SpendRuleDraft[]>(() => draftFromLimits(gateway.spend_limits))

  useEffect(() => {
    setEnabled(Boolean(gateway.spend_limits?.enabled))
    setRules(draftFromLimits(gateway.spend_limits))
  }, [gateway.id, gateway.modified_at])

  useEffect(() => {
    let cancelled = false
    setLegacyLoading(true)
    aiGatewayPlatformApi.spendingLimit(accountId)
      .then((body) => { if (!cancelled) { setLegacy(body); setLegacyError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        setLegacy(null)
        setLegacyError(permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')))
      })
      .finally(() => { if (!cancelled) setLegacyLoading(false) })
    return () => { cancelled = true }
  }, [accountId, legacyReload, t])

  function updateRule(index: number, next: Partial<SpendRuleDraft>): void {
    setRules((current) => current.map((rule, position) => (position === index ? { ...rule, ...next } : rule)))
  }

  async function saveLimits(): Promise<void> {
    const parsed = rules.map((rule) => ({
      ...(rule.id ? { id: rule.id } : {}),
      limit: Number(rule.limit),
      window: Number(rule.window),
      technique: rule.technique,
    }))
    if (enabled && parsed.some((rule) => !Number.isFinite(rule.limit) || rule.limit <= 0
      || !Number.isInteger(rule.window) || rule.window <= 0)) {
      toast({ title: t('cloudflare.ai_platform.billing_invalid_rule'), tone: 'danger' })
      return
    }
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.billing_gateway_save'),
      description: enabled
        ? t('cloudflare.ai_platform.billing_gateway_save_hint', { count: parsed.length })
        : t('cloudflare.ai_platform.billing_gateway_disable_hint'),
      confirmLabel: t('cloudflare.ai_platform.save'),
    })
    if (!accepted) return
    setSaving(true)
    try {
      await aiGatewayPlatformApi.setSpendLimits(accountId, gateway.id, {
        enabled,
        rules: enabled ? parsed : [],
      })
      toast({ title: t('cloudflare.ai_platform.billing_gateway_saved'), tone: 'success' })
      onChanged()
    } catch (reason) {
      toast({ title: permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  async function disableLimits(): Promise<void> {
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.billing_gateway_clear'),
      description: t('cloudflare.ai_platform.billing_gateway_clear_hint'),
      confirmLabel: t('cloudflare.ai_platform.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    setSaving(true)
    try {
      await aiGatewayPlatformApi.setSpendLimits(accountId, gateway.id, { enabled: false, rules: [] })
      toast({ title: t('cloudflare.ai_platform.billing_gateway_saved'), tone: 'success' })
      onChanged()
    } catch (reason) {
      toast({ title: permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  async function clearLegacy(): Promise<void> {
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.billing_clear'),
      description: t('cloudflare.ai_platform.billing_clear_hint'),
      confirmLabel: t('cloudflare.ai_platform.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    try {
      await aiGatewayPlatformApi.clearSpendingLimit(accountId)
      toast({ title: t('cloudflare.ai_platform.limit_cleared'), tone: 'success' })
      setLegacyReload((value) => value + 1)
    } catch (reason) {
      toast({ title: permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    }
  }

  return (
    <AiPanel title={t('cloudflare.ai_platform.section_billing')} bodyClassName="space-y-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
            {t('cloudflare.ai_platform.billing_gateway_title')}
          </h3>
          <div className="flex items-center gap-2">
            <span className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
              {t('cloudflare.ai_platform.billing_gateway_enabled')}
            </span>
            <Switch
              checked={enabled}
              label={t('cloudflare.ai_platform.billing_gateway_enabled')}
              onChange={(next) => setEnabled(next)}
            />
          </div>
        </div>
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {t('cloudflare.ai_platform.billing_gateway_hint')}
        </p>
        {enabled ? (
          <div className="space-y-2">
            {rules.map((rule, index) => (
              <div key={`${rule.id ?? 'new'}-${index}`} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_auto] sm:items-end">
                <Field label={t('cloudflare.ai_platform.billing_limit')}>
                  <Input type="number" min={0} step="0.01" value={rule.limit} onChange={(event) => updateRule(index, { limit: event.target.value })} />
                </Field>
                <Field label={t('cloudflare.ai_platform.billing_window')}>
                  <Input type="number" min={1} value={rule.window} onChange={(event) => updateRule(index, { window: event.target.value })} />
                </Field>
                <Field label={t('cloudflare.ai_platform.billing_technique')}>
                  <SelectMenu
                    label={t('cloudflare.ai_platform.billing_technique')}
                    value={rule.technique}
                    options={[
                      { value: 'fixed', label: t('cloudflare.ai_platform.billing_fixed') },
                      { value: 'sliding', label: t('cloudflare.ai_platform.billing_sliding') },
                    ]}
                    onChange={(value) => updateRule(index, { technique: value as 'fixed' | 'sliding' })}
                  />
                </Field>
                <Button size="sm" variant="secondary" onClick={() => setRules((current) => current.filter((_, position) => position !== index))}>
                  {t('cloudflare.ai_platform.delete')}
                </Button>
              </div>
            ))}
            {rules.length === 0 ? <AiEmpty>{t('cloudflare.ai_platform.billing_no_rules')}</AiEmpty> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={rules.length >= 20} onClick={() => setRules((current) => [...current, { limit: '1', window: '86400', technique: 'fixed' }])}>
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.billing_add_rule')}
          </Button>
          <Button size="sm" variant="primary" loading={saving} onClick={() => { void saveLimits() }}>
            {t('cloudflare.ai_platform.save')}
          </Button>
          <Button size="sm" variant="secondary" loading={saving} onClick={() => { void disableLimits() }}>
            {t('cloudflare.ai_platform.billing_gateway_clear')}
          </Button>
        </div>
      </div>

      <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
        <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
          {t('cloudflare.ai_platform.billing_legacy_title')}
        </h3>
        {legacyLoading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
        {legacyError ? <AiError message={legacyError} /> : null}
        {!legacyLoading && !legacyError && legacy ? (
          legacy.enabled ? (
            <p className="flex flex-wrap items-center gap-2 text-[length:var(--text-12-5)] text-[var(--text-primary)]">
              <Badge tone="warning">{t('cloudflare.ai_platform.billing_enabled')}</Badge>
              {t('cloudflare.ai_platform.billing_amount', {
                amount: legacy.config.amount ?? 0,
                duration: legacy.config.duration ?? '—',
                strategy: legacy.config.strategy ?? '—',
              })}
              <Button size="sm" variant="secondary" onClick={() => { void clearLegacy() }}>{t('cloudflare.ai_platform.billing_clear')}</Button>
            </p>
          ) : (
            <p className="text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.billing_disabled')}</p>
          )
        ) : null}
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.billing_deprecated')}</p>
      </div>
    </AiPanel>
  )
}
