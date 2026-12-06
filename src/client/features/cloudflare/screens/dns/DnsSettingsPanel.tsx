/**
 * Zone-level DNS settings: CNAME flattening, multi-provider mode, NS TTL and the zone mode.
 *
 * Nameservers and the SOA record are shown read-only; changing them is a dashboard/registrar task and
 * a mistaken write would take the zone off the air.
 */
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { dnsApi, type DnsSettings, type ZoneHint } from '../../api/dns'
import { useCfT } from '../../i18n'
import { PanelError } from './PanelError'
import { SwitchRow } from './SwitchRow'

const ZONE_MODE_CHOICES = [
  { value: 'standard', label: 'standard' },
  { value: 'cdn_only', label: 'cdn_only' },
  { value: 'dns_only', label: 'dns_only' },
]

export function DnsSettingsPanel({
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
  const [settings, setSettings] = useState<DnsSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [flatten, setFlatten] = useState(false)
  const [multiProvider, setMultiProvider] = useState(false)
  const [secondaryOverrides, setSecondaryOverrides] = useState(false)
  const [nsTtl, setNsTtl] = useState(86400)
  const [zoneMode, setZoneMode] = useState('standard')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    dnsApi.getDnsSettings(domain, hint)
      .then((body) => {
        if (cancelled) return
        setSettings(body.settings)
        setFlatten(body.settings.flattenAllCnames)
        setMultiProvider(body.settings.multiProvider)
        setSecondaryOverrides(body.settings.secondaryOverrides)
        setNsTtl(body.settings.nsTtl || 86400)
        setZoneMode(body.settings.zoneMode || 'standard')
      })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [domain, hint?.accountId, hint?.zoneId, nonce])

  async function save(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      const body = await dnsApi.updateDnsSettings(domain, {
        flatten_all_cnames: flatten,
        multi_provider: multiProvider,
        secondary_overrides: secondaryOverrides,
        ns_ttl: nsTtl,
        zone_mode: zoneMode as 'standard' | 'cdn_only' | 'dns_only',
      }, hint)
      setSettings(body.settings)
      toast({ title: t('cloudflare.dns.dns_settings_saved'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('cloudflare.dns.dns_settings_title')}
        </h3>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button size="sm" variant="primary" loading={busy} disabled={readOnly} onClick={() => void save()}>
            {uiT('common.save')}
          </Button>
        </div>
      </div>

      <SwitchRow
        label={t('cloudflare.dns.dns_flatten')}
        hint={t('cloudflare.dns.dns_flatten_hint')}
        checked={flatten}
        disabled={readOnly}
        onChange={setFlatten}
      />
      <SwitchRow
        label={t('cloudflare.dns.dns_multi_provider')}
        hint={t('cloudflare.dns.dns_multi_provider_hint')}
        checked={multiProvider}
        disabled={readOnly}
        onChange={setMultiProvider}
      />
      <SwitchRow
        label={t('cloudflare.dns.dns_secondary_overrides')}
        hint={t('cloudflare.dns.dns_secondary_overrides_hint')}
        checked={secondaryOverrides}
        disabled={readOnly}
        onChange={setSecondaryOverrides}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('cloudflare.dns.dns_ns_ttl')} hint={t('cloudflare.dns.dns_ns_ttl_hint')}>
          <Input
            type="number"
            min={30}
            max={86400}
            value={nsTtl}
            disabled={readOnly}
            onChange={(event) => setNsTtl(Number(event.target.value) || 30)}
          />
        </Field>
        <Field label={t('cloudflare.dns.dns_zone_mode')}>
          <SelectMenu
            label={t('cloudflare.dns.dns_zone_mode')}
            value={zoneMode}
            options={ZONE_MODE_CHOICES}
            disabled={readOnly}
            onChange={setZoneMode}
          />
        </Field>
      </div>

      <dl className="grid grid-cols-1 gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 text-[length:var(--text-12)] sm:grid-cols-2">
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dns_nameservers')}</dt>
          <dd className="mt-1 font-mono text-[length:var(--text-11)]">{settings?.nameserversType || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dns_soa_mname')}</dt>
          <dd className="mt-1 break-all font-mono text-[length:var(--text-11)]">{settings?.soa.mname || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dns_soa_rname')}</dt>
          <dd className="mt-1 break-all font-mono text-[length:var(--text-11)]">{settings?.soa.rname || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dns_soa_ttl')}</dt>
          <dd className="mt-1">{settings?.soa.ttl || '—'}</dd>
        </div>
      </dl>
    </div>
  )
}
