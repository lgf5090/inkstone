/**
 * DNSSEC for one zone: the signing status and the DS record a parent zone needs.
 *
 * Enabling is a single Cloudflare PATCH; the panel never edits keys or algorithms, so the only write
 * it offers is the on/off switch the API defines.
 */
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { confirm } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import { dnsApi, type DnssecState, type ZoneHint } from '../../api/dns'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'
import { PanelError } from './PanelError'

export function DnssecPanel({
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
  const [state, setState] = useState<DnssecState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    dnsApi.getDnssec(domain, hint)
      .then((body) => { if (!cancelled) setState(body.dnssec) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [domain, hint?.accountId, hint?.zoneId, nonce])

  async function toggle(): Promise<void> {
    if (!state || busy) return
    const next = state.status === 'active' ? 'disabled' : 'active'
    const ok = await confirm({
      title: next === 'active' ? t('cloudflare.dns.dnssec_enable_title') : t('cloudflare.dns.dnssec_disable_title'),
      description: next === 'active'
        ? t('cloudflare.dns.dnssec_enable_confirm')
        : t('cloudflare.dns.dnssec_disable_confirm'),
      confirmLabel: next === 'active' ? t('cloudflare.dns.dnssec_enable') : t('cloudflare.dns.dnssec_disable'),
      cancelLabel: uiT('common.cancel'),
      tone: next === 'active' ? 'default' : 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      const body = await dnsApi.updateDnssec(domain, next, hint)
      setState(body.dnssec)
      toast({ title: t('cloudflare.dns.dnssec_saved'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />

  const active = state?.status === 'active'
  const pending = state?.status === 'pending'

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
            {t('cloudflare.dns.dnssec_title')}
          </h3>
          <Badge tone={active ? 'success' : pending ? 'warning' : 'neutral'}>
            {state?.status || t('cloudflare.dns.dnssec_disabled')}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
          <Button
            size="sm"
            variant={active ? 'secondary' : 'primary'}
            loading={busy}
            disabled={readOnly || pending}
            onClick={() => void toggle()}
          >
            {active ? t('cloudflare.dns.dnssec_disable') : t('cloudflare.dns.dnssec_enable')}
          </Button>
        </div>
      </div>

      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_hint')}</p>

      <dl className="grid grid-cols-1 gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3 text-[length:var(--text-12)] sm:grid-cols-2">
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_ds')}</dt>
          <dd className="mt-1 flex min-w-0 items-center gap-1">
            <span className="min-w-0 break-all font-mono text-[length:var(--text-11)]">{state?.ds || '—'}</span>
            {state?.ds ? <CopyButton text={state.ds} size="xs" /> : null}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_digest')}</dt>
          <dd className="mt-1 break-all font-mono text-[length:var(--text-11)]">{state?.digest || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_algorithm')}</dt>
          <dd className="mt-1">{state?.algorithm || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_key_tag')}</dt>
          <dd className="mt-1">{state?.keyTag || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_digest_type')}</dt>
          <dd className="mt-1">{state?.digestType || '—'}</dd>
        </div>
        <div>
          <dt className="text-[var(--text-tertiary)]">{t('cloudflare.dns.dnssec_modified')}</dt>
          <dd className="mt-1">{state?.modifiedOn || '—'}</dd>
        </div>
      </dl>
    </div>
  )
}
