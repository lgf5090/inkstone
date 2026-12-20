/**
 * AI Gateway overview: the selected gateway's settings and the edit modal for its name and flags.
 */
import { useEffect, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { Checkbox, Field, Input } from '../../../../../components/form'
import { Modal, confirm } from '../../../../../components/overlay'
import { Badge, Button } from '../../../../../components/primitives'
import { SelectMenu } from '../../../../../components/select-menu'
import { CopyButton } from '../../../../../components/copy-button'
import { aiGatewayPlatformApi, type PlatformGateway } from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { useUi } from '../../../../../store/ui'
import { AiError, AiPanel } from '../AiPanel'
import { GatewayField, permissionText, when } from './shared'

export function OverviewSection({ accountId, gateway, cfAccountId, onChanged }: {
  accountId: string
  gateway: PlatformGateway
  cfAccountId: string
  onChanged: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [provider, setProvider] = useState('workers-ai')
  const [endpoint, setEndpoint] = useState('')
  const [endpointError, setEndpointError] = useState<string | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [cache, setCache] = useState('0')
  const [interval, setIntervalValue] = useState('0')
  const [limit, setLimit] = useState('0')
  const [attempts, setAttempts] = useState('0')
  const [delay, setDelay] = useState('0')
  const [collect, setCollect] = useState(true)
  const [technique, setTechnique] = useState<'fixed' | 'sliding'>('fixed')
  const [backoff, setBackoff] = useState<'constant' | 'linear' | 'exponential'>('constant')
  const [authenticated, setAuthenticated] = useState(false)
  const [byokOnly, setByokOnly] = useState(false)
  const [invalidate, setInvalidate] = useState(true)

  function openEdit(): void {
    setCache(String(gateway.cache_ttl ?? 0))
    setIntervalValue(String(gateway.rate_limiting_interval ?? 0))
    setLimit(String(gateway.rate_limiting_limit ?? 0))
    setAttempts(String(gateway.retry_max_attempts ?? 0))
    setDelay(String(gateway.retry_delay ?? 0))
    setCollect(gateway.collect_logs)
    setTechnique(gateway.rate_limiting_technique === 'sliding' ? 'sliding' : 'fixed')
    setBackoff(gateway.retry_backoff === 'linear' || gateway.retry_backoff === 'exponential'
      ? gateway.retry_backoff
      : 'constant')
    setAuthenticated(gateway.authentication === true)
    setByokOnly(gateway.byok_only === true)
    setInvalidate(gateway.cache_invalidate_on_update !== false)
    setEditOpen(true)
  }

  async function submitEdit(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      // Send every editable field: a partial PUT must never reset the settings this form does not
      // happen to show. The server merges absent fields from the current gateway as a second guard.
      await aiGatewayPlatformApi.updateGateway(accountId, gateway.id, {
        cache_ttl: Number(cache) || 0,
        cache_invalidate_on_update: invalidate,
        collect_logs: collect,
        rate_limiting_interval: Number(interval) || 0,
        rate_limiting_limit: Number(limit) || 0,
        rate_limiting_technique: technique,
        authentication: authenticated,
        byok_only: byokOnly,
        retry_max_attempts: Number(attempts) || undefined,
        retry_delay: Number(delay) || undefined,
        retry_backoff: backoff,
      })
      toast({ title: t('cloudflare.ai_platform.updated_toast'), tone: 'success' })
      setEditOpen(false)
      onChanged()
    } catch (error) {
      toast({ title: permissionText(error, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeGateway(): Promise<void> {
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.delete_gateway'),
      description: t('cloudflare.ai_platform.delete_gateway_hint', { id: gateway.id }),
      confirmLabel: t('cloudflare.ai_platform.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    try {
      await aiGatewayPlatformApi.deleteGateway(accountId, gateway.id)
      toast({ title: t('cloudflare.ai_platform.deleted_toast'), tone: 'success' })
      onChanged()
    } catch (error) {
      toast({ title: permissionText(error, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    }
  }

  useEffect(() => {
    let cancelled = false
    aiGatewayPlatformApi.gatewayUrl(accountId, gateway.id, provider)
      .then((body) => { if (!cancelled) { setEndpoint(body.url); setEndpointError(null) } })
      .catch((error: unknown) => {
        if (cancelled) return
        setEndpoint('')
        setEndpointError(permissionText(error, t('cloudflare.ai_platform.plan_unsupported')))
      })
    return () => { cancelled = true }
  }, [accountId, gateway.id, provider, t])

  const providerOptions = [
    { value: 'workers-ai', label: 'Workers AI' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'google-ai-studio', label: 'Google AI Studio' },
  ]

  return (
    <>
    <AiPanel
      title={t('cloudflare.ai_platform.section_overview')}
      actions={(
        <span className="flex items-center gap-1">
          <Button size="sm" variant="secondary" onClick={openEdit}>
            <Pencil aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.edit')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => { void removeGateway() }}>
            <Trash2 aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.delete')}
          </Button>
        </span>
      )}
      bodyClassName="space-y-3"
    >
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <GatewayField label={t('cloudflare.ai_platform.gateway_id')}>{gateway.id}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.created')}>{when(gateway.created_at)}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.modified')}>{when(gateway.modified_at)}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.cache_ttl')}>
          {gateway.cache_ttl ? `${gateway.cache_ttl}s` : t('cloudflare.ai_platform.cache_disabled')}
          {gateway.cache_invalidate_on_update ? ` · ${t('cloudflare.ai_platform.cache_invalidate')}` : ''}
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.rate_limit')}>
          {gateway.rate_limiting_limit
            ? t('cloudflare.ai_platform.rate_limit_value', {
              limit: gateway.rate_limiting_limit,
              interval: gateway.rate_limiting_interval ?? 0,
            })
            : '—'}
          {gateway.rate_limiting_technique ? ` · ${gateway.rate_limiting_technique}` : ''}
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.retry')}>
          {gateway.retry_max_attempts
            ? t('cloudflare.ai_platform.retry_value', {
              attempts: gateway.retry_max_attempts,
              delay: gateway.retry_delay ?? 0,
              backoff: gateway.retry_backoff ?? 'constant',
            })
            : '—'}
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.workers_billing')}>{gateway.workers_ai_billing_mode ?? 'postpaid'}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.log_management')}>
          {gateway.log_management ? `${gateway.log_management} · ${gateway.log_management_strategy ?? ''}` : '—'}
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.collect_logs')}>
          <Badge tone={gateway.collect_logs ? 'success' : 'neutral'}>{gateway.collect_logs ? 'on' : 'off'}</Badge>
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.authenticated')}>
          <Badge tone={gateway.authentication ? 'success' : 'neutral'}>{gateway.authentication ? 'on' : 'off'}</Badge>
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.byok_only')}>
          <Badge tone={gateway.byok_only ? 'warning' : 'neutral'}>{gateway.byok_only ? 'on' : 'off'}</Badge>
        </GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.zdr')}>
          <Badge tone={gateway.zdr ? 'success' : 'neutral'}>{gateway.zdr ? 'on' : 'off'}</Badge>
        </GatewayField>
      </dl>
      <div className="flex flex-wrap items-end gap-2 border-t border-[var(--border-subtle)] pt-3">
        <Field label={t('cloudflare.ai_platform.endpoint_provider')} className="w-44">
          <SelectMenu label={t('cloudflare.ai_platform.endpoint_provider')} value={provider} options={providerOptions} onChange={setProvider} width={200} />
        </Field>
        {endpointError ? <AiError message={endpointError} /> : null}
        {endpoint ? (
          <div className="flex min-w-0 flex-1 items-end gap-2">
            <Field label={t('cloudflare.ai_platform.endpoint')} className="min-w-0 flex-1">
              <Input readOnly value={endpoint} aria-label={t('cloudflare.ai_platform.endpoint')} className="font-mono" />
            </Field>
            <CopyButton text={endpoint} label={t('cloudflare.ai_platform.copy')} />
          </div>
        ) : null}
      </div>
      {cfAccountId ? null : <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.no_cf_account_id')}</p>}
    </AiPanel>
    <Modal
      open={editOpen}
      onClose={() => setEditOpen(false)}
      title={t('cloudflare.ai_platform.edit_gateway')}
      width={560}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setEditOpen(false)}>{t('cloudflare.ai_platform.cancel')}</Button>
          <Button onClick={() => { void submitEdit() }} disabled={busy}>
            {busy ? t('cloudflare.ai_platform.saving') : t('cloudflare.ai_platform.save')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('cloudflare.ai_platform.cache_ttl')}>
            <Input type="number" min={0} value={cache} onChange={(event) => setCache(event.target.value)} />
          </Field>
          <Field label={t('cloudflare.ai_platform.rate_interval')}>
            <Input type="number" min={0} value={interval} onChange={(event) => setIntervalValue(event.target.value)} />
          </Field>
          <Field label={t('cloudflare.ai_platform.rate_limit')}>
            <Input type="number" min={0} value={limit} onChange={(event) => setLimit(event.target.value)} />
          </Field>
          <Field label={t('cloudflare.ai_platform.retry_attempts')}>
            <Input type="number" min={0} max={5} value={attempts} onChange={(event) => setAttempts(event.target.value)} />
          </Field>
          <Field label={t('cloudflare.ai_platform.retry_delay')}>
            <Input type="number" min={0} max={60000} value={delay} onChange={(event) => setDelay(event.target.value)} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('cloudflare.ai_platform.rate_technique')}>
            <SelectMenu
              label={t('cloudflare.ai_platform.rate_technique')}
              value={technique}
              options={[
                { value: 'fixed', label: t('cloudflare.ai_platform.technique_fixed') },
                { value: 'sliding', label: t('cloudflare.ai_platform.technique_sliding') },
              ]}
              onChange={(value) => setTechnique(value === 'sliding' ? 'sliding' : 'fixed')}
              width={220}
            />
          </Field>
          <Field label={t('cloudflare.ai_platform.retry_backoff')}>
            <SelectMenu
              label={t('cloudflare.ai_platform.retry_backoff')}
              value={backoff}
              options={[
                { value: 'constant', label: t('cloudflare.ai_platform.backoff_constant') },
                { value: 'linear', label: t('cloudflare.ai_platform.backoff_linear') },
                { value: 'exponential', label: t('cloudflare.ai_platform.backoff_exponential') },
              ]}
              onChange={(value) => setBackoff(
                value === 'linear' || value === 'exponential' ? value : 'constant',
              )}
              width={220}
            />
          </Field>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Checkbox checked={collect} onChange={setCollect} label={t('cloudflare.ai_platform.collect_logs')} />
          <Checkbox checked={invalidate} onChange={setInvalidate} label={t('cloudflare.ai_platform.edit_cache_invalidate')} />
          <Checkbox checked={authenticated} onChange={setAuthenticated} label={t('cloudflare.ai_platform.edit_authentication')} />
          <Checkbox checked={byokOnly} onChange={setByokOnly} label={t('cloudflare.ai_platform.edit_byok_only')} />
        </div>
      </div>
    </Modal>
    </>
  )
}
