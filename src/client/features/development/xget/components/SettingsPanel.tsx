import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Copy, Check, FlaskConical, Globe, KeyRound, RefreshCw, RotateCcw, Save, ScrollText, Server, Settings2, ShieldCheck, SquareTerminal, Zap } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import type { XgetAuditEntry, XgetSettings } from '@shared/development/xget/types'
import { XGET_CONFIG_DEFAULTS, XGET_CONFIG_LIMITS, XGET_KNOWN_METHODS } from '@shared/development/xget/constants'
import { t } from '../../../../lib/i18n'
import { fullTime } from '../../../../lib/time'
import { cn } from '../../../../lib/cn'
import { copyText } from '../../../../lib/clipboard'
import { Badge, Button } from '../../../../components/primitives'
import { Input, Field, Select, Switch } from '../../../../components/form'
import { confirm } from '../../../../components/overlay'
import { LoadingBlock } from '../../../../components/feedback'
import { useUiStore } from '../../../../lib/ui-store'
import { xgetApi, describeXgetError } from '../api'
import { buildEcosystemCommands } from '../utils/commands'
import { MaintenancePanel } from './MaintenancePanel'

const AUDIT_ACTION_KEYS: Record<string, MessageKey> = {
  'settings.update': 'development.xget.settings.audit.settings_update',
  'settings.import': 'development.xget.settings.audit.settings_import',
  'cache.purge': 'development.xget.settings.audit.cache_purge',
  'token.set': 'development.xget.settings.audit.token_set',
  'token.clear': 'development.xget.settings.audit.token_clear',
  'proxy.denied': 'development.xget.settings.audit.proxy_denied',
  'proxy.rate_limited': 'development.xget.settings.audit.proxy_rate_limited',
}

const AUDIT_DETAIL_KEYS: Record<string, MessageKey> = {
  'invalid-token': 'development.xget.settings.audit.detail_invalid_token',
  'anonymous-disabled': 'development.xget.settings.audit.detail_anonymous_disabled',
}

function formatAuditDetail(detail: string): string {
  if (!detail) return ''
  const key = AUDIT_DETAIL_KEYS[detail]
  return key ? t(key) : detail
}

interface EngineForm {
  timeout_seconds: string
  total_timeout_seconds: string
  max_retries: string
  retry_delay_ms: string
  cache_duration: string
  rate_limit_per_minute: string
  max_path_length: string
  allowAnonymous: boolean
  proxyAccessMode: 'members' | 'strict'
  protocolOverrideMethods: boolean
  rootIndexEnabled: boolean
  methodsText: string
  originsText: string
}

function formFrom(settings: XgetSettings): EngineForm {
  return {
    timeout_seconds: String(settings.config.timeout_seconds),
    total_timeout_seconds: String(settings.config.total_timeout_seconds),
    max_retries: String(settings.config.max_retries),
    retry_delay_ms: String(settings.config.retry_delay_ms),
    cache_duration: String(settings.config.cache_duration),
    rate_limit_per_minute: String(settings.config.rate_limit_per_minute),
    max_path_length: String(settings.config.max_path_length),
    allowAnonymous: settings.config.allow_anonymous,
    proxyAccessMode: settings.config.proxy_access_mode,
    protocolOverrideMethods: settings.config.protocol_override_methods,
    rootIndexEnabled: settings.config.root_index_enabled,
    methodsText: settings.config.allowed_methods.join(', '),
    originsText: settings.config.allowed_origins.join(', '),
  }
}

function parseMethods(value: string): string[] {
  return [...new Set(value.split(',').map((entry) => entry.trim().toUpperCase()).filter(Boolean))]
}

function parseOrigins(value: string): string[] {
  return value.split(',').map((entry) => entry.trim()).filter(Boolean)
}

type NumericField = 'timeout_seconds' | 'total_timeout_seconds' | 'max_retries' | 'retry_delay_ms' | 'cache_duration' | 'rate_limit_per_minute' | 'max_path_length'

const NUMERIC_FIELDS: readonly { key: NumericField; range: { readonly min: number; readonly max: number } }[] = [
  { key: 'timeout_seconds', range: XGET_CONFIG_LIMITS.timeoutSeconds },
  { key: 'total_timeout_seconds', range: XGET_CONFIG_LIMITS.totalTimeoutSeconds },
  { key: 'max_retries', range: XGET_CONFIG_LIMITS.maxRetries },
  { key: 'retry_delay_ms', range: XGET_CONFIG_LIMITS.retryDelayMs },
  { key: 'cache_duration', range: XGET_CONFIG_LIMITS.cacheDuration },
  { key: 'rate_limit_per_minute', range: XGET_CONFIG_LIMITS.rateLimitPerMinute },
  { key: 'max_path_length', range: XGET_CONFIG_LIMITS.maxPathLength },
]

function parseInteger(value: string, range: { readonly min: number; readonly max: number }): number | null {
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= range.min && parsed <= range.max ? parsed : null
}

function isValidOrigin(value: string): boolean {
  if (value === '*') return true
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/' &&
      !parsed.search &&
      !parsed.hash
    )
  } catch {
    return false
  }
}

function Panel({
  icon,
  title,
  description,
  action,
  children,
}: {
  icon: ReactNode
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
      <header className="flex items-start gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <span className="mt-0.5 text-[var(--accent)]">{icon}</span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{title}</h2>
          {description && <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{description}</p>}
        </div>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  )
}

export function SettingsPanel({
  settings,
  loading,
  error,
  onReload,
  onDirtyChange,
}: {
  settings: XgetSettings | null
  loading: boolean
  error: string | null
  onReload: () => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [form, setForm] = useState<EngineForm | null>(settings ? formFrom(settings) : null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [tokenInput, setTokenInput] = useState('')
  const [tokenSaving, setTokenSaving] = useState(false)
  const [tokenTesting, setTokenTesting] = useState(false)
  const [tokenTestResult, setTokenTestResult] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null)
  const [testPath, setTestPath] = useState('/gh/microsoft/vscode')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState('')
  const [auditEntries, setAuditEntries] = useState<XgetAuditEntry[] | null>(null)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState<string | null>(null)
  const testRequestRef = useRef(0)
  const copyTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const operationRef = useRef(false)

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  const dirty = useMemo(() => {
    if (!settings || !form) return false
    return JSON.stringify(form) !== JSON.stringify(formFrom(settings)) || tokenInput.length > 0
  }, [form, settings, tokenInput])
  dirtyRef.current = dirty

  useEffect(() => {
    if (!settings) {
      setForm(null)
      setErrors({})
      return
    }
    // A token save reload can return a fresh settings object while the engine form still has
    // unsaved edits; only adopt the server copy when the form is clean.
    if (dirtyRef.current) return
    setForm(formFrom(settings))
    setErrors({})
  }, [settings])

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => () => {
    onDirtyChange?.(false)
  }, [onDirtyChange])

  const ecosystem = useMemo(
    () =>
      settings
        ? buildEcosystemCommands(settings.proxy_base_url, { token: settings.has_proxy_token })
        : [],
    [settings],
  )

  async function copy(value: string, key: string): Promise<void> {
    const ok = await copyText(value)
    if (!ok) {
      useUiStore.getState().toast(t('development.xget.common.copy_failed'), 'error')
      return
    }
    setCopiedKey(key)
    useUiStore.getState().toast(t('development.xget.common.copied'), 'success')
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(''), 1500)
  }

  function clearError(key: string): void {
    setErrors((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function setNumber(key: keyof EngineForm, value: string): void {
    setForm((current) => (current ? { ...current, [key]: value } : current))
    clearError(key)
  }

  async function saveConfig(config: EngineForm): Promise<void> {
    const nextErrors: Record<string, string> = {}
    const numbers = {} as Record<NumericField, number>
    for (const { key, range } of NUMERIC_FIELDS) {
      const parsed = parseInteger(config[key], range)
      if (parsed === null) {
        nextErrors[key] = t('development.xget.settings.invalid_range', {
          min: range.min,
          max: range.max,
        })
      } else {
        numbers[key] = parsed
      }
    }

    const methods = parseMethods(config.methodsText)
    if (!methods.length) {
      nextErrors.methodsText = t('development.xget.settings.invalid_methods')
    } else {
      const known = new Set<string>(XGET_KNOWN_METHODS)
      const unsupported = methods.find((method) => !known.has(method))
      if (unsupported) {
        nextErrors.methodsText = t('development.xget.settings.unsupported_method', {
          method: unsupported,
        })
      }
    }

    const origins = parseOrigins(config.originsText)
    if (!origins.includes('*')) {
      const invalid = origins.find((origin) => !isValidOrigin(origin))
      if (invalid) {
        nextErrors.originsText = t('development.xget.settings.invalid_origin', { origin: invalid })
      }
    }

    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) return
    if (operationRef.current) return

    operationRef.current = true
    setSaving(true)
    try {
      const payload = {
        timeout_seconds: numbers.timeout_seconds,
        total_timeout_seconds: numbers.total_timeout_seconds,
        max_retries: numbers.max_retries,
        retry_delay_ms: numbers.retry_delay_ms,
        cache_duration: numbers.cache_duration,
        rate_limit_per_minute: numbers.rate_limit_per_minute,
        max_path_length: numbers.max_path_length,
        allow_anonymous: config.allowAnonymous,
        proxy_access_mode: config.proxyAccessMode,
        protocol_override_methods: config.protocolOverrideMethods,
        root_index_enabled: config.rootIndexEnabled,
        allowed_methods: methods,
        allowed_origins: origins,
      }
      const saved =
        settings?.config_version === undefined
          ? await xgetApi.saveSettings(payload)
          : await xgetApi.saveSettings(payload, settings.config_version)
      if (saved?.config && settings) setForm(formFrom({ ...settings, config: saved.config }))
      else setForm(config)
      setErrors({})
      useUiStore.getState().toast(t('development.xget.settings.saved'), 'success')
      await onReload()
    } catch (cause) {
      useUiStore.getState().toast(`${t('development.xget.settings.save_failed')}: ${describeXgetError(cause)}`, 'error')
    } finally {
      operationRef.current = false
      setSaving(false)
    }
  }

  async function resetConfig(): Promise<void> {
    if (!(await confirm({ title: t('development.xget.settings.reset'), description: t('development.xget.settings.reset_confirm'), tone: 'danger' }))) return
    const defaults: EngineForm = {
      timeout_seconds: String(XGET_CONFIG_DEFAULTS.timeout_seconds),
      total_timeout_seconds: String(XGET_CONFIG_DEFAULTS.total_timeout_seconds),
      max_retries: String(XGET_CONFIG_DEFAULTS.max_retries),
      retry_delay_ms: String(XGET_CONFIG_DEFAULTS.retry_delay_ms),
      cache_duration: String(XGET_CONFIG_DEFAULTS.cache_duration),
      rate_limit_per_minute: String(XGET_CONFIG_DEFAULTS.rate_limit_per_minute),
      max_path_length: String(XGET_CONFIG_DEFAULTS.max_path_length),
      allowAnonymous: XGET_CONFIG_DEFAULTS.allow_anonymous,
      proxyAccessMode: XGET_CONFIG_DEFAULTS.proxy_access_mode,
      protocolOverrideMethods: XGET_CONFIG_DEFAULTS.protocol_override_methods,
      rootIndexEnabled: XGET_CONFIG_DEFAULTS.root_index_enabled,
      methodsText: XGET_CONFIG_DEFAULTS.allowed_methods.join(', '),
      originsText: XGET_CONFIG_DEFAULTS.allowed_origins.join(', '),
    }
    await saveConfig(defaults)
  }

  function generateToken(): void {
    // 24 random bytes become 32 base64url characters, above the 24-character minimum and
    // within the token charset the server accepts.
    const bytes = crypto.getRandomValues(new Uint8Array(24))
    const token = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    setTokenInput(token)
  }

  async function saveToken(): Promise<void> {
    if (operationRef.current) return
    operationRef.current = true
    setTokenSaving(true)
    try {
      const result = await xgetApi.setToken(tokenInput.trim())
      setTokenInput('')
      setTokenTestResult(null)
      useUiStore.getState().toast(
        result.has_proxy_token ? t('development.xget.settings.token_set') : t('development.xget.settings.token_cleared'),
        'success',
      )
      await onReload()
    } catch (cause) {
      useUiStore.getState().toast(`${t('development.xget.settings.token_save_failed')}: ${describeXgetError(cause)}`, 'error')
    } finally {
      operationRef.current = false
      setTokenSaving(false)
    }
  }

  async function testToken(): Promise<void> {
    setTokenTesting(true)
    setTokenTestResult(null)
    try {
      const result = await xgetApi.testToken(tokenInput.trim())
      if (!result.token_configured) {
        setTokenTestResult({ tone: 'warn', text: t('development.xget.settings.token_test_no_token') })
      } else if (tokenInput.trim() === '') {
        setTokenTestResult({ tone: 'warn', text: t('development.xget.settings.token_test_empty') })
      } else if (!result.token_matched) {
        setTokenTestResult({ tone: 'warn', text: t('development.xget.settings.token_test_mismatch') })
      } else if (!result.gate_accepted) {
        setTokenTestResult({ tone: 'error', text: t('development.xget.settings.token_test_gate_failed') })
      } else if (result.probe?.ok) {
        setTokenTestResult({
          tone: 'ok',
          text: t('development.xget.settings.token_test_ok', {
            status: result.probe.status,
            ms: result.probe.latency_ms,
          }),
        })
      } else {
        setTokenTestResult({
          tone: 'error',
          text: t('development.xget.settings.token_test_failed', { status: result.probe?.status ?? 0 }),
        })
      }
    } catch (cause) {
      setTokenTestResult({ tone: 'error', text: describeXgetError(cause) })
    } finally {
      setTokenTesting(false)
    }
  }

  async function loadAudit(): Promise<void> {
    setAuditLoading(true)
    setAuditError(null)
    try {
      const page = await xgetApi.getAudit({ limit: 20 })
      setAuditEntries(page.entries)
    } catch (cause) {
      setAuditError(describeXgetError(cause))
    } finally {
      setAuditLoading(false)
    }
  }

  async function runTest(): Promise<void> {
    const requestId = ++testRequestRef.current
    setTesting(true)
    setTestResult(null)
    try {
      const result = await xgetApi.testTarget(testPath.trim())
      if (requestId !== testRequestRef.current) return
      const probe = await xgetApi.probeTarget(testPath.trim())
      if (requestId !== testRequestRef.current) return
      if (probe.ok) {
        setTestResult({
          ok: true,
          text: t('development.xget.settings.test_probe_ok', {
            platform: result.platform,
            status: probe.status,
            ms: probe.latency_ms,
            cache: probe.cache ?? '-',
          }),
        })
      } else {
        setTestResult({
          ok: false,
          text: t('development.xget.settings.test_probe_fail', {
            status: probe.status,
            ms: probe.latency_ms,
          }),
        })
      }
    } catch (cause) {
      if (requestId !== testRequestRef.current) return
      setTestResult({ ok: false, text: t('development.xget.settings.test_fail', { msg: describeXgetError(cause) }) })
    } finally {
      if (requestId === testRequestRef.current) setTesting(false)
    }
  }

  if (loading && !settings) return <LoadingBlock />
  if (settings && !form) return <LoadingBlock />
  if (!settings || !form) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-4 py-10 text-center">
        <p className="text-[length:var(--text-13)] text-[var(--danger)]">{error ?? t('development.xget.settings.load_failed')}</p>
        <Button variant="secondary" size="sm" onClick={() => void onReload()}>
          {t('development.xget.settings.retry')}
        </Button>
      </div>
    )
  }

  const canManage = settings.can_manage
  const readOnly = settings.read_only === true
  const busy = saving || tokenSaving
  const disabled = !canManage || busy
  const errorHint = (key: string) =>
    errors[key] ? (
      <span role="alert" className="text-[var(--danger)]">
        {errors[key]}
      </span>
    ) : undefined

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('development.xget.settings.title')}</h2>
        <p className="mt-0.5 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.xget.settings.subtitle')}</p>
      </div>
      {error && <p className="rounded-[var(--r-md)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
      {readOnly ? (
        <p className="text-[length:var(--text-12)] text-[var(--warning)]">{t('development.xget.settings.read_only')}</p>
      ) : !canManage ? (
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.xget.settings.owner_only')}</p>
      ) : null}

      <Panel
        icon={<Server size={16} />}
        title={t('development.xget.settings.instance')}
        description={t('development.xget.settings.instance_desc')}
        action={<Badge>{t('development.xget.settings.platform_count')}: {settings.platform_count}</Badge>}
      >
        <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2">
          <Globe size={15} className="shrink-0 text-[var(--text-tertiary)]" />
          <code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)] text-[var(--text-primary)]" title={t('development.xget.settings.base_url')}>{settings.proxy_base_url}</code>
          <Button variant="ghost" size="sm" aria-label={`${t('development.xget.common.copy')}: ${settings.proxy_base_url}`} onClick={() => void copy(settings.proxy_base_url, 'base')} className="px-1.5">
            {copiedKey === 'base' ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
          </Button>
        </div>
      </Panel>

      <Panel icon={<Settings2 size={16} />} title={t('development.xget.settings.engine')} description={t('development.xget.settings.engine_desc')}>
        <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <Field label={t('development.xget.settings.timeout_seconds')} hint={errorHint('timeout_seconds') ?? t('development.xget.settings.timeout_seconds_desc')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.timeoutSeconds.min} max={XGET_CONFIG_LIMITS.timeoutSeconds.max} value={form.timeout_seconds} disabled={disabled} invalid={Boolean(errors.timeout_seconds)} onChange={(event) => setNumber('timeout_seconds', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.total_timeout_seconds')} hint={errorHint('total_timeout_seconds') ?? t('development.xget.settings.total_timeout_seconds_desc')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.totalTimeoutSeconds.min} max={XGET_CONFIG_LIMITS.totalTimeoutSeconds.max} value={form.total_timeout_seconds} disabled={disabled} invalid={Boolean(errors.total_timeout_seconds)} onChange={(event) => setNumber('total_timeout_seconds', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.max_retries')} hint={errorHint('max_retries') ?? t('development.xget.settings.max_retries_desc')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.maxRetries.min} max={XGET_CONFIG_LIMITS.maxRetries.max} value={form.max_retries} disabled={disabled} invalid={Boolean(errors.max_retries)} onChange={(event) => setNumber('max_retries', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.retry_delay_ms')} hint={errorHint('retry_delay_ms')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.retryDelayMs.min} max={XGET_CONFIG_LIMITS.retryDelayMs.max} value={form.retry_delay_ms} disabled={disabled} invalid={Boolean(errors.retry_delay_ms)} onChange={(event) => setNumber('retry_delay_ms', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.cache_duration')} hint={errorHint('cache_duration') ?? t('development.xget.settings.cache_duration_desc')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.cacheDuration.min} max={XGET_CONFIG_LIMITS.cacheDuration.max} value={form.cache_duration} disabled={disabled} invalid={Boolean(errors.cache_duration)} onChange={(event) => setNumber('cache_duration', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.rate_limit_per_minute')} hint={errorHint('rate_limit_per_minute') ?? t('development.xget.settings.rate_limit_per_minute_desc')}>
            <Input type="number" min={XGET_CONFIG_LIMITS.rateLimitPerMinute.min} max={XGET_CONFIG_LIMITS.rateLimitPerMinute.max} value={form.rate_limit_per_minute} disabled={disabled} invalid={Boolean(errors.rate_limit_per_minute)} onChange={(event) => setNumber('rate_limit_per_minute', event.target.value)} />
          </Field>
          <Field label={t('development.xget.settings.allowed_methods')} hint={errorHint('methodsText') ?? t('development.xget.settings.allowed_methods_desc')}>
            <Input
              value={form.methodsText}
              disabled={disabled}
              invalid={Boolean(errors.methodsText)}
              className="font-mono"
              onChange={(event) => {
                setForm({ ...form, methodsText: event.target.value })
                clearError('methodsText')
              }}
            />
          </Field>
          <Field label={t('development.xget.settings.allowed_origins')} hint={errorHint('originsText') ?? t('development.xget.settings.allowed_origins_desc')}>
            <Input
              value={form.originsText}
              disabled={disabled}
              invalid={Boolean(errors.originsText)}
              className="font-mono"
              onChange={(event) => {
                setForm({ ...form, originsText: event.target.value })
                clearError('originsText')
              }}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label={t('development.xget.settings.max_path_length')} hint={errorHint('max_path_length') ?? t('development.xget.settings.max_path_length_desc')}>
              <Input type="number" min={XGET_CONFIG_LIMITS.maxPathLength.min} max={XGET_CONFIG_LIMITS.maxPathLength.max} value={form.max_path_length} disabled={disabled} invalid={Boolean(errors.max_path_length)} className="sm:max-w-56" onChange={(event) => setNumber('max_path_length', event.target.value)} />
            </Field>
          </div>
        </div>
        <div className="mt-4 flex items-start justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('development.xget.settings.allow_anonymous')}</p>
            <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.xget.settings.allow_anonymous_desc')}</p>
          </div>
          <Switch
            checked={form.allowAnonymous}
            disabled={disabled}
            onChange={(next) => setForm({ ...form, allowAnonymous: next })}
            label={t('development.xget.settings.allow_anonymous')}
          />
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field
            label={t('development.xget.settings.proxy_access_mode')}
            hint={errorHint('proxyAccessMode') ?? t('development.xget.settings.proxy_access_mode_desc')}
          >
            <Select
              value={form.proxyAccessMode}
              disabled={disabled}
              onChange={(event) =>
                setForm({
                  ...form,
                  proxyAccessMode: event.target.value === 'strict' ? 'strict' : 'members',
                })
              }
            >
              <option value="members">{t('development.xget.settings.proxy_access_mode_members')}</option>
              <option value="strict">{t('development.xget.settings.proxy_access_mode_strict')}</option>
            </Select>
          </Field>
          <div className="flex items-start justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('development.xget.settings.root_index_enabled')}</p>
              <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.xget.settings.root_index_enabled_desc')}</p>
            </div>
            <Switch
              checked={form.rootIndexEnabled}
              disabled={disabled}
              onChange={(next) => setForm({ ...form, rootIndexEnabled: next })}
              label={t('development.xget.settings.root_index_enabled')}
            />
          </div>
          <div className="flex items-start justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('development.xget.settings.protocol_override_methods')}</p>
              <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.xget.settings.protocol_override_methods_desc')}</p>
            </div>
            <Switch
              checked={form.protocolOverrideMethods}
              disabled={disabled}
              onChange={(next) => setForm({ ...form, protocolOverrideMethods: next })}
              label={t('development.xget.settings.protocol_override_methods')}
            />
          </div>
        </div>
        <div className="mt-5 flex items-center gap-2">
          <Button variant="primary" size="sm" icon={<Save size={14} />} loading={saving} disabled={disabled} onClick={() => void saveConfig(form)}>
            {t('development.xget.settings.save')}
          </Button>
          <Button variant="secondary" size="sm" icon={<RotateCcw size={14} />} disabled={disabled} onClick={() => void resetConfig()}>
            {t('development.xget.settings.reset')}
          </Button>
        </div>
      </Panel>

      <Panel
        icon={<ShieldCheck size={16} />}
        title={t('development.xget.settings.access')}
        description={t('development.xget.settings.access_desc')}
        action={<Badge tone={settings.has_proxy_token ? 'success' : 'neutral'}>{settings.has_proxy_token ? t('development.xget.settings.token_on') : t('development.xget.settings.token_off')}</Badge>}
      >
        {!settings.has_proxy_token && form.allowAnonymous && <p className="mb-2 text-[length:var(--text-11)] text-[var(--warning)]">{t('development.xget.settings.open_warning')}</p>}
        {!settings.has_proxy_token && !form.allowAnonymous && <p className="mb-2 text-[length:var(--text-11)] text-[var(--warning)]">{t('development.xget.settings.closed_no_token_warning')}</p>}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <Input
              type="password"
              value={tokenInput}
              disabled={!canManage || busy}
              onChange={(event) => {
                setTokenInput(event.target.value)
                setTokenTestResult(null)
              }}
              aria-label={t('development.xget.settings.token_label')}
              placeholder={settings.has_proxy_token ? t('development.xget.settings.token_placeholder') : t('development.xget.settings.token_label')}
              leading={<KeyRound size={15} />}
              className="font-mono"
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} />}
            disabled={!canManage || busy}
            onClick={generateToken}
          >
            {t('development.xget.settings.token_generate')}
          </Button>
          <Button variant="secondary" size="sm" icon={<Save size={14} />} loading={tokenSaving} disabled={!canManage || busy} onClick={() => void saveToken()}>
            {t('development.xget.settings.save')}
          </Button>
        </div>
        <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.xget.settings.token_hint')}</p>
        <code className="mt-2 block rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2.5 py-2 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">
          {'X-Xget-Token: <token>'}
        </code>
        <p className="mt-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('development.xget.settings.token_carrier_hint')}</p>
        <p className="mt-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('development.xget.settings.token_git_hint')}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Zap size={14} />}
            loading={tokenTesting}
            disabled={!canManage || busy || tokenTesting}
            onClick={() => void testToken()}
          >
            {t('development.xget.settings.token_test')}
          </Button>
          {tokenTestResult && (
            <span
              role={tokenTestResult.tone === 'error' ? 'alert' : 'status'}
              className={cn(
                'text-[length:var(--text-11)]',
                tokenTestResult.tone === 'ok'
                  ? 'text-[var(--success)]'
                  : tokenTestResult.tone === 'warn'
                    ? 'text-[var(--warning)]'
                    : 'text-[var(--danger)]',
              )}
            >
              {tokenTestResult.text}
            </span>
          )}
        </div>
      </Panel>

      {canManage && (
        <Panel
          icon={<ScrollText size={16} />}
          title={t('development.xget.settings.audit')}
          description={t('development.xget.settings.audit_desc')}
          action={
            <Button
              variant="secondary"
              size="sm"
              loading={auditLoading}
              onClick={() => void loadAudit()}
            >
              {auditLoading
                ? t('development.xget.settings.audit_loading')
                : t('development.xget.settings.audit_load')}
            </Button>
          }
        >
          {auditError && (
            <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">
              {t('development.xget.settings.audit_failed')}: {auditError}
            </p>
          )}
          {auditEntries && auditEntries.length === 0 && !auditError && (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('development.xget.settings.audit_empty')}
            </p>
          )}
          {auditEntries && auditEntries.length > 0 && (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {auditEntries.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1.5 text-[length:var(--text-11)]">
                  <span className="shrink-0 tabular text-[var(--text-tertiary)]">{fullTime(entry.at)}</span>
                  <span className="shrink-0 font-medium text-[var(--text-primary)]">
                    {t(AUDIT_ACTION_KEYS[entry.action] ?? 'development.xget.settings.audit.unknown')}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-secondary)]" title={`${entry.actor}${entry.detail ? ` · ${formatAuditDetail(entry.detail)}` : ''}`}>
                    {entry.actor}
                    {entry.detail ? ` · ${formatAuditDetail(entry.detail)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {canManage && (
        <MaintenancePanel settings={settings} disabled={!canManage} onReload={onReload} />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel icon={<FlaskConical size={16} />} title={t('development.xget.settings.test')} description={t('development.xget.settings.test_desc')}>
          <div className="flex gap-2">
            <Input
              value={testPath}
              onChange={(event) => {
                testRequestRef.current += 1
                setTesting(false)
                setTestResult(null)
                setTestPath(event.target.value)
              }}
              onKeyUp={(event) => {
                if (event.key === 'Enter') void runTest()
              }}
              aria-label={t('development.xget.settings.test')}
              placeholder={t('development.xget.settings.test_path_placeholder')}
              className="font-mono"
            />
            <Button variant="secondary" size="sm" icon={<RotateCcw size={14} className={cn(testing && 'animate-spin')} />} disabled={testing} onClick={() => void runTest()}>
              {testing ? t('development.xget.settings.testing') : t('development.xget.settings.test_run')}
            </Button>
          </div>
          {testResult && (
            <div
              role="status"
              className={cn(
                'mt-2 rounded-[var(--r-md)] border px-3 py-2 font-mono text-[length:var(--text-11)]',
                testResult.ok
                  ? 'border-[color-mix(in_oklab,var(--success)_30%,transparent)] text-[var(--success)]'
                  : 'border-[color-mix(in_oklab,var(--danger)_30%,transparent)] text-[var(--danger)]',
              )}
            >
              {testResult.text}
            </div>
          )}
        </Panel>

        <Panel icon={<SquareTerminal size={16} />} title={t('development.xget.settings.ecosystem')} description={t('development.xget.settings.ecosystem_desc')}>
          {settings.has_proxy_token && (
            <p className="mb-2 text-[length:var(--text-11)] text-[var(--warning)]">
              {t('development.xget.settings.ecosystem_token_warning')}
            </p>
          )}
          <div className="space-y-2">
            {ecosystem.map((command) => (
              <div key={command.id} className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2">
                <span className="w-20 shrink-0 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)] sm:w-28">
                  {t(command.labelKey)}
                </span>
                <code className="order-3 w-full min-w-0 flex-1 basis-full truncate font-mono text-[length:var(--text-11)] text-[var(--text-primary)] sm:order-none sm:w-auto sm:basis-auto" title={command.command}>
                  {command.command}
                </code>
                <Button variant="ghost" size="sm" aria-label={`${t('development.xget.settings.copy_cmd')}: ${command.command}`} onClick={() => void copy(command.command, command.id)} className="px-1.5">
                  {copiedKey === command.id ? <Check size={13} className="text-[var(--success)]" /> : <Copy size={13} />}
                </Button>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  )
}
