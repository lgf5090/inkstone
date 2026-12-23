/** Certificate application page and domain application rows. */
import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { navigateToPath } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button, SectionLabel } from '../../../components/primitives'
import { Checkbox, Field, Input, Switch } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { applyChallengeOptions, applyDomainErrorKey, matchProviderForDomain } from './rules'
import type { CerthubCa, CerthubDnsProviderView, CerthubKeyAlgorithm, CerthubOrderView, CerthubOverview, CerthubQuotaView, CerthubSettingsView } from '../../../../shared/development/certhub/types'
import { ALGORITHM_OPTIONS, api, caLabel, caOptions, keyAlgorithmLabel, providerName, toastError } from './certhub-app-support'
import { Panel } from './CerthubShared'
export interface DomainForm { id: string; name: string; wildcard: boolean; primary: boolean; challengeMode: 'dns-01' | 'http-01'; dnsProviderId: string; providerPinned?: boolean }

/**
 * One domain line of the request form. The label lives on the `Checkbox` itself: an earlier version
 * wrapped the control in a `<label>` that also printed the same string, so every checkbox read twice.
 */
export function ApplyDomainRow({ row, providers, onChange, onPrimary, onRemove, error }: {
  row: DomainForm
  providers: CerthubDnsProviderView[]
  onChange: (patch: Partial<DomainForm>) => void
  onPrimary: (next: boolean) => void
  onRemove?: () => void
  error?: string
}) {
  const errorId = error ? `certhub-domain-error-${row.id}` : undefined
  return (
    <div className="space-y-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-2">
      <div className="flex items-center gap-2">
        <Input value={row.name} onChange={(event) => onChange({ name: event.target.value })} placeholder={t('development.certhub.apply.domain_placeholder')} aria-label={t('development.certhub.cert.domain')} aria-invalid={Boolean(error)} aria-describedby={errorId} />
        {onRemove ? <Button size="sm" variant="ghost" aria-label={t('development.certhub.apply.remove_domain')} onClick={onRemove} icon={<Trash2 size={14} />} /> : null}
      </div>
      {error ? <p id={errorId} role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{t(error as never)}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Checkbox checked={row.wildcard} onChange={(next) => onChange({ wildcard: next, ...(next ? { challengeMode: 'dns-01' as const } : {}) })} label={t('development.certhub.apply.wildcard')} />
        <Checkbox checked={row.primary} onChange={onPrimary} label={t('development.certhub.apply.primary')} />
        <SelectMenu label={t('development.certhub.apply.challenge')} value={row.challengeMode} options={applyChallengeOptions(row.wildcard).map((option) => ({ value: option.value, label: t(option.labelKey as never), disabled: option.disabled }))} onChange={(value) => onChange({ challengeMode: value })} size="sm" width={200} />
        {row.challengeMode === 'dns-01' ? <SelectMenu label={t('development.certhub.apply.provider')} value={row.dnsProviderId} options={[{ value: '', label: t('development.certhub.apply.provider_none') }, ...providers.map((provider) => ({ value: provider.id, label: provider.label }))]} onChange={(value) => onChange({ dnsProviderId: value })} size="sm" width={200} /> : null}
      </div>
      {row.wildcard ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.apply.wildcard_dns_only')}</p> : null}
    </div>
  )
}

export function ApplyPage({ compact }: { compact: boolean }) {
  const [domains, setDomains] = useState<DomainForm[]>([{ id: crypto.randomUUID(), name: '', wildcard: false, primary: true, challengeMode: 'dns-01', dnsProviderId: '' }])
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [ca, setCa] = useState<CerthubCa>('lets-encrypt')
  const [caChoices, setCaChoices] = useState(() => caOptions())
  const [algorithm, setAlgorithm] = useState<CerthubKeyAlgorithm>('eccp256')
  const [autoRenew, setAutoRenew] = useState(true)
  const [environment, setEnvironment] = useState<'production' | 'staging'>('production')
  const [stagingAvailable, setStagingAvailable] = useState(false)
  const [providers, setProviders] = useState<CerthubDnsProviderView[]>([])
  const [subject, setSubject] = useState({ country: '', state: '', locality: '', organization: '', organizationUnit: '' })
  const [tagsInput, setTagsInput] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [domainErrors, setDomainErrors] = useState<Record<string, string>>({})
  const [quota, setQuota] = useState<CerthubQuotaView | null>(null)
  const [captcha, setCaptcha] = useState({ enabled: false, siteKey: '' })
  const [captchaToken, setCaptchaToken] = useState('')
  const [providersError, setProvidersError] = useState(false)
  const captchaRef = useRef<HTMLDivElement>(null)
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null)
  useEffect(() => {
    api<{ items: CerthubDnsProviderView[] }>('/dns-providers')
      .then((data) => { setProviders(data.items); setProvidersError(false) })
      .catch((reason) => {
        console.warn('[certhub] DNS providers failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setProviders([])
        setProvidersError(true)
      })
  }, [])
  useEffect(() => {
    api<CerthubOverview>('/overview')
      .then((data) => setQuota(data.quota))
      .catch((reason) => {
        console.warn('[certhub] quota failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setQuota(null)
      })
  }, [])
  // A provider that covers the typed domain is the one the automatic path can actually write to.
  // The fill only touches rows the reader has not pinned: choosing the manual option explicitly is a
  // decision, and a later keystroke in the name must not silently undo it.
  useEffect(() => {
    if (providers.length === 0) return
    setDomains((current) => current.map((row) => {
      if (row.providerPinned) return row
      const matched = matchProviderForDomain(row.name, providers)
      return matched && matched !== row.dnsProviderId ? { ...row, dnsProviderId: matched } : row
    }))
  }, [providers])
  const quotaReached = Boolean(quota && [
    quota.maxActiveCerts > 0 && quota.activeCerts >= quota.maxActiveCerts,
    quota.pendingOrders >= quota.pendingLimit,
    quota.dailyUsed >= quota.dailyLimit,
    quota.monthlyUsed >= quota.monthlyLimit,
  ].some(Boolean))
  useEffect(() => {
    let cancelled = false
    Promise.all([
      api<{ enabledCas: CerthubCa[]; staging: boolean; captcha: { enabled: boolean; siteKey: string } }>('/health')
        .catch((reason) => {
          console.warn('[certhub] health failed to load:', reason instanceof Error ? reason.name : 'unknown')
          return null
        }),
      api<{ settings: CerthubSettingsView }>('/settings')
        .catch((reason) => {
          console.warn('[certhub] settings failed to load:', reason instanceof Error ? reason.name : 'unknown')
          return null
        }),
    ]).then(([health, settings]) => {
      if (cancelled) return
      let enabledCas: CerthubCa[] | undefined
      if (health) {
        enabledCas = health.enabledCas
        setCaptcha(health.captcha)
        setStagingAvailable(Boolean(health.staging))
      }
      const choices = caOptions(enabledCas)
      if (choices.length > 0) setCaChoices(choices)
      if (settings) {
        const s = settings.settings
        const preferred = s.defaultCa
        const nextCa = choices.find((option) => option.value === preferred)?.value ?? choices[0]?.value
        if (nextCa) setCa(nextCa)
        setAlgorithm(s.defaultKeyAlgorithm)
        setAutoRenew(s.defaultAutoRenew)
      } else if (choices.length > 0) {
        setCa((current) => choices.some((option) => option.value === current) ? current : choices[0]!.value)
      }
    })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (step !== 3 || !captcha.enabled || !captcha.siteKey || !captchaRef.current) return
    const scope = window as unknown as { turnstile?: { render: (element: HTMLElement, options: Record<string, unknown>) => string; remove: (id: string) => void } }
    let widgetId = ''
    const render = () => {
      if (!scope.turnstile || !captchaRef.current) return
      widgetId = scope.turnstile.render(captchaRef.current, { sitekey: captcha.siteKey, callback: (token: string) => setCaptchaToken(token) })
    }
    if (scope.turnstile) render()
    else {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.onload = render
      document.head.appendChild(script)
    }
    return () => {
      if (widgetId && scope.turnstile) scope.turnstile.remove(widgetId)
    }
  }, [captcha.enabled, captcha.siteKey, step])
  const update = (id: string, patch: Partial<DomainForm>) => setDomains((current) => current.map((row) => {
    if (row.id !== id) return row
    const next = { ...row, ...patch }
    if (patch.dnsProviderId !== undefined) next.providerPinned = true
    else if (patch.name !== undefined && !row.providerPinned) next.dnsProviderId = matchProviderForDomain(patch.name, providers)
    return next
  }))
  const validateDomains = (): boolean => {
    const rows = domains.filter((row) => row.name.trim())
    const rowErrors: Record<string, string> = {}
    for (const row of rows) {
      const rowKey = applyDomainErrorKey([row])
      if (rowKey) rowErrors[row.id] = rowKey
    }
    const errorKey = applyDomainErrorKey(rows)
    if (Object.keys(rowErrors).length > 0) {
      setDomainErrors(rowErrors)
      setFormError(null)
      return false
    }
    setDomainErrors({})
    if (errorKey) {
      setFormError(errorKey)
      return false
    }
    setFormError(null)
    return true
  }
  const nextStep = () => {
    if (step === 1 && !validateDomains()) return
    if (step < 3) setStep((step + 1) as 1 | 2 | 3)
  }
  const submit = async () => {
    if (busy) return
    if (!validateDomains()) {
      setStep(1)
      return
    }
    if (quotaReached) {
      setFormError('development.certhub.apply.quota_reached')
      return
    }
    const rows = domains.filter((row) => row.name.trim())
    if (captcha.enabled && !captchaToken) {
      setStep(3)
      toastError(new Error(t('development.certhub.apply.captcha_hint')))
      return
    }
    setBusy(true)
    try {
      const body = {
        domains: rows.map((row) => ({ name: row.name, wildcard: row.wildcard, primary: row.primary, challengeMode: row.challengeMode, dnsProviderId: row.dnsProviderId || undefined })),
        ca,
        keyAlgorithm: algorithm,
        autoRenew,
        tags: tags,
        note: note.trim(),
        captchaToken: captcha.enabled ? captchaToken : undefined,
        subject: {
          country: subject.country || undefined,
          state: subject.state || undefined,
          locality: subject.locality || undefined,
          organization: subject.organization || undefined,
          organizationUnit: subject.organizationUnit || undefined,
        },
      }
      const signature = JSON.stringify({ ...body, captchaToken: undefined })
      if (!idempotencyRef.current || idempotencyRef.current.signature !== signature) {
        idempotencyRef.current = { signature, key: crypto.randomUUID() }
      }
      const result = await api<{ order: CerthubOrderView }>(
        environment === 'staging' ? '/orders?environment=staging' : '/orders',
        {
          method: 'POST',
          idempotencyKey: idempotencyRef.current.key,
          body,
        },
      )
      idempotencyRef.current = null
      navigateToPath(`/development/certhub/certificates/${result.order.id}`)
    } catch (reason) {
      toastError(reason)
    } finally {
      setBusy(false)
    }
  }
  const stepItems: Array<{ value: 1 | 2 | 3; label: string }> = [
    { value: 1, label: 'development.certhub.apply.step_domains' },
    { value: 2, label: 'development.certhub.apply.step_settings' },
    { value: 3, label: 'development.certhub.apply.step_review' },
  ]
  const currentLabel = stepItems.find((item) => item.value === step)?.label ?? stepItems[0]!.label
  const validDomains = domains.filter((row) => row.name.trim())
  const tags = Array.from(new Map(tagsInput.split(/[,\uFF0C]/).map((tag) => tag.trim()).filter(Boolean).map((tag) => [tag.toLowerCase(), tag] as const)).values())
  const subjectSummary = [
    subject.country ? `${t('development.certhub.apply.subject_country')}: ${subject.country}` : '',
    subject.state ? `${t('development.certhub.apply.subject_state')}: ${subject.state}` : '',
    subject.locality ? `${t('development.certhub.apply.subject_locality')}: ${subject.locality}` : '',
    subject.organization ? `${t('development.certhub.apply.subject_organization')}: ${subject.organization}` : '',
    subject.organizationUnit ? `${t('development.certhub.apply.subject_organization_unit')}: ${subject.organizationUnit}` : '',
  ].filter(Boolean)
  return (
    <Panel title={t('development.certhub.apply.title')} subtitle={t(currentLabel as never)}>
      <form onSubmit={(event) => { event.preventDefault(); if (step < 3) { nextStep(); return } void submit() }}>
        <ol className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1" aria-label={t('development.certhub.apply.title')}>
          {stepItems.map((item, index) => (
            <li key={item.value} className="flex items-center gap-2">
              <span
                aria-current={step === item.value ? 'step' : undefined}
                className={cn(
                  'flex items-center gap-1.5 text-[length:var(--text-12)]',
                  step === item.value ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]',
                )}
              >
                <span className={cn(
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[length:var(--text-11)]',
                  step === item.value ? 'bg-[var(--accent)] text-[var(--accent-contrast)]' : 'bg-[var(--bg-sunken)] text-[var(--text-tertiary)]',
                )}>{item.value}</span>
                {t(item.label as never)}
              </span>
              {index < stepItems.length - 1 ? <span aria-hidden="true" className="text-[var(--text-quaternary)]">/</span> : null}
            </li>
          ))}
        </ol>
        {step === 1 ? (
          <div className="min-w-0 space-y-3">
            <SectionLabel>{t('development.certhub.apply.step_domains')}</SectionLabel>
            {domains.map((row) => (
              <ApplyDomainRow
                key={row.id}
                row={row}
                providers={providers}
                onChange={(patch) => {
                  if (patch.name !== undefined) setDomainErrors((current) => { const next = { ...current }; delete next[row.id]; return next })
                  update(row.id, patch)
                }}
                onPrimary={(next) => setDomains((current) => current.map((entry) => ({ ...entry, primary: entry.id === row.id ? next : false })))}
                error={domainErrors[row.id]}
                {...(domains.length > 1 ? { onRemove: () => setDomains((current) => current.filter((entry) => entry.id !== row.id)) } : {})}
              />
            ))}
            <Button type="button" size="sm" icon={<Plus size={14} />} onClick={() => setDomains((current) => [...current, { id: crypto.randomUUID(), name: '', wildcard: false, primary: false, challengeMode: 'dns-01', dnsProviderId: '' }])}>{t('development.certhub.apply.add_domain')}</Button>
            {formError ? <p role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{t(formError as never)}</p> : null}
            {providersError ? <p role="status" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{t('development.certhub.error.generic')}</p> : null}
          </div>
        ) : null}
        {step === 2 ? (
          <div className="min-w-0 space-y-3">
            <SectionLabel>{t('development.certhub.apply.step_settings')}</SectionLabel>
            <Field label={t('development.certhub.apply.ca')} hint={t('development.certhub.apply.ca_hint')}><SelectMenu label={t('development.certhub.apply.ca')} value={ca} options={caChoices} onChange={setCa} /></Field>
            {stagingAvailable ? (
              <Field label={t('development.certhub.apply.environment')} hint={t('development.certhub.apply.environment_hint')}>
                <SelectMenu
                  label={t('development.certhub.apply.environment')}
                  value={environment}
                  options={[
                    { value: 'production', label: t('development.certhub.apply.environment_production') },
                    { value: 'staging', label: t('development.certhub.apply.environment_staging') },
                  ]}
                  onChange={(value) => setEnvironment(value === 'staging' ? 'staging' : 'production')}
                />
              </Field>
            ) : null}
            <Field label={t('development.certhub.apply.algorithm')} hint={t('development.certhub.apply.algorithm_hint')}><SelectMenu label={t('development.certhub.apply.algorithm')} value={algorithm} options={ALGORITHM_OPTIONS} onChange={setAlgorithm} /></Field>
            <div className="flex items-center justify-between gap-2"><span className="text-[length:var(--text-12)]">{t('development.certhub.apply.auto_renew')}</span><Switch checked={autoRenew} onChange={setAutoRenew} label={t('development.certhub.apply.auto_renew')} /></div>
            <SectionLabel>{t('development.certhub.apply.subject')}</SectionLabel>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Input value={subject.country} onChange={(event) => setSubject({ ...subject, country: event.target.value })} aria-label={t('development.certhub.apply.subject_country')} placeholder={t('development.certhub.apply.subject_country')} maxLength={2} />
              <Input value={subject.state} onChange={(event) => setSubject({ ...subject, state: event.target.value })} aria-label={t('development.certhub.apply.subject_state')} placeholder={t('development.certhub.apply.subject_state')} />
              <Input value={subject.locality} onChange={(event) => setSubject({ ...subject, locality: event.target.value })} aria-label={t('development.certhub.apply.subject_locality')} placeholder={t('development.certhub.apply.subject_locality')} />
              <Input value={subject.organization} onChange={(event) => setSubject({ ...subject, organization: event.target.value })} aria-label={t('development.certhub.apply.subject_organization')} placeholder={t('development.certhub.apply.subject_organization')} />
              <Input value={subject.organizationUnit} onChange={(event) => setSubject({ ...subject, organizationUnit: event.target.value })} aria-label={t('development.certhub.apply.subject_organization_unit')} placeholder={t('development.certhub.apply.subject_organization_unit')} />
            </div>
            {quota ? <p className={cn('text-[length:var(--text-11-5)]', quotaReached ? 'text-[var(--danger)]' : 'text-[var(--text-tertiary)]')}>{t('development.certhub.apply.quota_line', { certsUsed: quota.activeCerts, certsLimit: quota.maxActiveCerts, dailyUsed: quota.dailyUsed, dailyLimit: quota.dailyLimit })}</p> : null}
            <Field label={t('development.certhub.apply.tags')} hint={t('development.certhub.apply.tags_placeholder')}>
              <Input value={tagsInput} onChange={(event) => setTagsInput(event.target.value)} aria-label={t('development.certhub.apply.tags')} placeholder={t('development.certhub.apply.tags_placeholder')} />
            </Field>
            <Field label={t('development.certhub.apply.note')}>
              <Input value={note} onChange={(event) => setNote(event.target.value)} aria-label={t('development.certhub.apply.note')} placeholder={t('development.certhub.apply.note_placeholder')} maxLength={500} />
            </Field>
          </div>
        ) : null}
        {step === 3 ? (
          <div className="space-y-3">
            <div className={cn('grid grid-cols-1 gap-3', !compact && 'lg:grid-cols-2')}>
            <div className="space-y-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
              <SectionLabel>{t('development.certhub.apply.step_domains')}</SectionLabel>
              <ul className="space-y-1.5 text-[length:var(--text-12-5)]">
                {validDomains.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-medium text-[var(--text-primary)]">{row.wildcard ? `*.${row.name}` : row.name}</span>
                    {row.primary ? <span className="rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.certhub.apply.primary')}</span> : null}
                    <span className="text-[var(--text-tertiary)]">{t(row.challengeMode === 'dns-01' ? 'development.certhub.challenge.dns_01' : 'development.certhub.challenge.http_01')}</span>
                    {row.challengeMode === 'dns-01' ? <span className="text-[var(--text-tertiary)]">{providerName(providers, row.dnsProviderId)}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-2 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
              <SectionLabel>{t('development.certhub.apply.step_settings')}</SectionLabel>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-[length:var(--text-12-5)] sm:grid-cols-2">
                <div><dt className="text-[var(--text-tertiary)]">{t('development.certhub.apply.ca')}</dt><dd className="text-[var(--text-primary)]">{caLabel(ca)}</dd></div>
                <div><dt className="text-[var(--text-tertiary)]">{t('development.certhub.apply.environment')}</dt><dd className="text-[var(--text-primary)]">{t(environment === 'staging' ? 'development.certhub.apply.environment_staging' : 'development.certhub.apply.environment_production')}</dd></div>
                <div><dt className="text-[var(--text-tertiary)]">{t('development.certhub.apply.algorithm')}</dt><dd className="text-[var(--text-primary)]">{keyAlgorithmLabel(algorithm)}</dd></div>
                <div><dt className="text-[var(--text-tertiary)]">{t('development.certhub.apply.auto_renew')}</dt><dd className="text-[var(--text-primary)]">{t(autoRenew ? 'development.certhub.apply.yes' : 'development.certhub.apply.no')}</dd></div>
              </dl>
              {subjectSummary.length > 0 ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{subjectSummary.join(' · ')}</p> : null}
              {tags.length > 0 ? <div className="flex flex-wrap items-center gap-1.5"><span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.apply.tags')}:</span>{tags.map((tag) => <span key={tag} className="rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">{tag}</span>)}</div> : null}
              {note.trim() ? <p className="break-all text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.apply.note')}: {note.trim()}</p> : null}
            </div>
            </div>
            {captcha.enabled ? <div ref={captchaRef} className="min-h-[65px]" /> : null}
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {step > 1 ? <Button type="button" variant="ghost" disabled={busy} onClick={() => setStep((step - 1) as 1 | 2 | 3)}>{t('development.certhub.apply.back')}</Button> : null}
          {step < 3 ? (
            <Button type="button" variant="primary" disabled={step === 2 && quotaReached} onClick={nextStep}>{t('development.certhub.apply.next')}</Button>
          ) : (
            <Button type="submit" variant="primary" loading={busy} disabled={busy}>{t('development.certhub.apply.submit')}</Button>
          )}
        </div>
      </form>
    </Panel>
  )
}
