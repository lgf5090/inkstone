import { useEffect, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type {
  WebsshAuthMethod,
  WebsshCredential,
  WebsshEgressMode,
  WebsshEgressTestPhase,
  WebsshEgressTestResult,
  WebsshRegionHint,
  WebsshHost,
  WebsshHostGroup,
  WebsshHostIconKind,
  WebsshKey,
  WebsshProvider,
} from '@shared/webssh/types'
import { WEBSSH_BUILTIN_PROVIDERS } from '@shared/webssh/providers'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { ColorWheelTrigger } from '../../components/color-field'
import { Field, Input, Segmented, Select, Switch, Textarea } from '../../components/form'
import { Modal, confirm } from '../../components/overlay'
import { SelectMenu } from '../../components/select-menu'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { websshApi, type WebsshHostPayload } from './api'
import { HostIcon, providerText } from './HostIcon'
import { HostIconPicker } from './HostIconPicker'
import { regionLabel, regionOptions } from './egress-regions'

interface HostDraft {
  name: string
  host: string
  port: string
  username: string
  groupId: string
  authMethod: WebsshAuthMethod
  credentialId: string
  keyId: string
  termType: string
  /** Only UTF-8 is accepted by the worker today; preserved on edit so older rows keep their value. */
  encoding: string
  initialCommand: string
  color: string
  tags: string
  notes: string
  favorite: boolean
  pinned: boolean
  provider: string
  iconKind: WebsshHostIconKind
  iconValue: string
  iconUrl: string
  egressRegion: '' | 'auto' | WebsshRegionHint
  egressMode: '' | WebsshEgressMode
  jumpHostId: string
  proxyHost: string
  proxyPort: string
  proxyAuth: 'none' | 'password'
  proxyUsername: string
  proxyCredentialId: string
  fallbackEnabled: '' | 'on' | 'off'
  fallbackMode: '' | WebsshEgressMode
}

const COLOR_EXAMPLE_PLACEHOLDER = '#000000'

const PROBE_STEP_KEY: Record<WebsshEgressTestPhase, string> = {
  dns: 'webssh.egress.phase.dns',
  connect: 'webssh.egress.phase.connect',
  handshake: 'webssh.egress.phase.handshake',
  auth: 'webssh.egress.phase.auth',
  shell: 'webssh.egress.test.step.shell',
  forward: 'webssh.egress.test.step.forward',
}

function probeStepLabel(phase: WebsshEgressTestPhase): string {
  return t(PROBE_STEP_KEY[phase] as Parameters<typeof t>[0])
}

function draftFrom(host: WebsshHost | null): HostDraft {
  return {
    name: host?.name ?? '',
    host: host?.host ?? '',
    port: String(host?.port ?? 22),
    username: host?.username ?? 'root',
    groupId: host?.groupId ?? '',
    authMethod: host?.authMethod ?? 'password',
    credentialId: host?.credentialId ?? '',
    keyId: host?.keyId ?? '',
    termType: host?.termType ?? 'xterm-256color',
    encoding: host?.encoding ?? 'utf-8',
    initialCommand: host?.initialCommand ?? '',
    color: host?.color ?? '',
    tags: host?.tags.join(', ') ?? '',
    notes: host?.notes ?? '',
    favorite: host?.favorite ?? false,
    pinned: host?.pinned ?? false,
    provider: host?.provider ?? 'other',
    iconKind: host?.iconKind ?? '',
    iconValue: host?.iconValue ?? '',
    iconUrl: host?.iconUrl ?? '',
    egressRegion: host?.egress.region ?? '',
    egressMode: host?.egress.mode ?? '',
    jumpHostId: host?.egress.jumpHostId ?? '',
    proxyHost: host?.egress.proxy.host ?? '',
    proxyPort: host?.egress.proxy.port ? String(host.egress.proxy.port) : '',
    proxyAuth: host?.egress.proxy.auth ?? 'none',
    proxyUsername: host?.egress.proxy.username ?? '',
    proxyCredentialId: host?.egress.proxy.credentialId ?? '',
    fallbackEnabled: host?.egress.fallback.enabled === null || host?.egress.fallback.enabled === undefined
      ? ''
      : host.egress.fallback.enabled ? 'on' : 'off',
    fallbackMode: host?.egress.fallback.mode ?? '',
  }
}

export function HostDialog({ open, host, hosts, groups, credentials, keys, providers, defaultGroupId, onClose, onSaved, onOpenCredentials, onOpenKeys, onProvidersChanged }: {
  open: boolean
  host: WebsshHost | null
  /** All saved hosts, used to pick a ProxyJump host other than this one. */
  hosts: WebsshHost[]
  groups: WebsshHostGroup[]
  credentials: WebsshCredential[]
  keys: WebsshKey[]
  providers: WebsshProvider[]
  /** A new host started from a folder row opens with that folder already chosen. */
  defaultGroupId?: string
  onClose: () => void
  onSaved: (host: WebsshHost) => void
  onOpenCredentials: () => void
  onOpenKeys: () => void
  onProvidersChanged: () => void
}) {
  const [draft, setDraft] = useState<HostDraft>(() => draftFrom(host))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [iconOpen, setIconOpen] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)
  const [providerEditing, setProviderEditing] = useState<string | null>(null)
  const [providerName, setProviderName] = useState('')
  const [providerColor, setProviderColor] = useState('')
  const [probeResults, setProbeResults] = useState<WebsshEgressTestResult[]>([])
  const [probeError, setProbeError] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)

  useEffect(() => {
    if (!open) return
    setDraft(host ? draftFrom(host) : { ...draftFrom(null), groupId: defaultGroupId ?? '' })
    setError(null)
    setSaving(false)
    setProbeResults([])
    setProbeError(null)
    setProbing(false)
  }, [open, host, defaultGroupId])

  const patch = (next: Partial<HostDraft>) => setDraft((current) => ({ ...current, ...next }))
  const missingAuth = draft.authMethod === 'password' ? !draft.credentialId : !draft.keyId
  const disabled = saving || !draft.name.trim() || !draft.host.trim() || !draft.username.trim() || missingAuth
  const regionMode = draft.egressRegion === '' ? 'inherit' : draft.egressRegion === 'auto' ? 'auto' : 'manual'
  const manualRegion = draft.egressRegion !== '' && draft.egressRegion !== 'auto' ? draft.egressRegion : null
  const rememberedRegion = host?.egress.regionResolved?.region ?? null
  const regionChoices = regionOptions()
  const modeOptions: Array<{ value: '' | WebsshEgressMode; label: string }> = [
    { value: '', label: t('webssh.egress.mode.inherit') },
    { value: 'direct', label: t('webssh.egress.mode.direct') },
    { value: 'jump', label: t('webssh.egress.mode.jump') },
    { value: 'socks5', label: t('webssh.egress.mode.socks5') },
    { value: 'http-connect', label: t('webssh.egress.mode.http_connect') },
  ]
  const fallbackModeOptions: Array<{ value: '' | WebsshEgressMode; label: string }> = [
    { value: '', label: t('webssh.egress.fallback.mode_inherit') },
    ...modeOptions.slice(1),
  ]
  const jumpHosts = hosts.filter((candidate) => candidate.id !== host?.id)
  const customProvider = providers.find((provider) => provider.id === draft.provider && provider.id.startsWith('custom:')) ?? null
  const removeCustomProvider = async () => {
    if (!customProvider) return
    const approved = await confirm({
      title: t('webssh.provider.remove_title'),
      description: t('webssh.provider.remove_description', { label: customProvider.label }),
      tone: 'danger',
      confirmLabel: t('webssh.actions.delete'),
    })
    if (!approved) return
    setError(null)
    try {
      await websshApi.deleteProvider(customProvider.id)
      patch({ provider: 'other' })
      onProvidersChanged()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t('webssh.error.generic'))
    }
  }
  const usesJump = draft.egressMode === 'jump' || draft.fallbackMode === 'jump'
  const usesProxy = draft.egressMode === 'socks5' || draft.egressMode === 'http-connect'
    || draft.fallbackMode === 'socks5' || draft.fallbackMode === 'http-connect'

  const submit = async () => {
    setSaving(true)
    setError(null)
    const payload: WebsshHostPayload = {
      name: draft.name.trim(),
      host: draft.host.trim(),
      port: Number(draft.port) || 22,
      username: draft.username.trim(),
      groupId: draft.groupId,
      authMethod: draft.authMethod,
      credentialId: draft.authMethod === 'password' ? draft.credentialId : '',
      keyId: draft.authMethod === 'publickey' ? draft.keyId : '',
      encoding: draft.encoding,
      termType: draft.termType.trim() || 'xterm-256color',
      initialCommand: draft.initialCommand,
      color: draft.color,
      tags: draft.tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      notes: draft.notes,
      favorite: draft.favorite,
      pinned: draft.pinned,
      provider: draft.provider,
      iconKind: draft.iconKind,
      iconValue: draft.iconValue,
      egress: {
        mode: draft.egressMode,
        region: draft.egressRegion,
        jumpHostId: draft.jumpHostId,
        proxy: {
          host: draft.proxyHost.trim(),
          port: Number(draft.proxyPort) || 0,
          auth: draft.proxyAuth,
          username: draft.proxyUsername.trim(),
          credentialId: draft.proxyAuth === 'password' ? draft.proxyCredentialId : '',
        },
        fallback: {
          enabled: draft.fallbackEnabled === '' ? null : draft.fallbackEnabled === 'on',
          mode: draft.fallbackMode,
        },
      },
    }
    try {
      const saved = host ? await websshApi.updateHost(host.id, payload) : await websshApi.createHost(payload)
      onSaved(saved)
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : t('webssh.error.generic'))
    } finally {
      setSaving(false)
    }
  }

  const runProbe = async () => {
    if (!host || probing) return
    const approved = await confirm({
      title: t('webssh.egress.test.confirm_title'),
      description: t('webssh.egress.test.confirm_description'),
      confirmLabel: t('webssh.egress.test.run'),
    })
    if (!approved) return
    setProbing(true)
    setProbeError(null)
    setProbeResults([])
    try {
      let regions: WebsshRegionHint[] = []
      try {
        const settings = await websshApi.egressSettings()
        regions = settings.regionCandidates.slice(0, 3)
      } catch {
        // Falling back to the server's default candidates still makes the probe usable.
      }
      const response = await websshApi.testEgress(host.id, regions.length > 0 ? { regions } : {})
      setProbeResults(response.results)
    } catch (caught) {
      setProbeError(caught instanceof ApiError ? caught.message : t('webssh.error.generic'))
    } finally {
      setProbing(false)
    }
  }

  return (
    <>
    <Modal
      open={open}
      onClose={onClose}
      title={host ? t('webssh.host.edit_title') : t('webssh.host.create_title')}
      description={host ? t('webssh.host.edit_description') : t('webssh.host.create_description')}
      width={620}
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('webssh.actions.cancel')}</Button>
          <Button variant="primary" onClick={submit} disabled={disabled} loading={saving}>{t('webssh.actions.save')}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('webssh.host.name')} required>
              <Input value={draft.name} onChange={(event) => patch({ name: event.target.value })} maxLength={80} autoFocus />
            </Field>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
              <Field label={t('webssh.host.provider')}>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <SelectMenu
                      label={t('webssh.host.provider')}
                      value={draft.provider}
                      onChange={(provider) => patch({ provider })}
                      options={[
                        ...WEBSSH_BUILTIN_PROVIDERS.map((provider) => ({ value: provider.id, label: providerText(provider.id, providers) })),
                        ...providers.filter((provider) => provider.id.startsWith('custom:')).map((provider) => ({ value: provider.id, label: provider.label })),
                      ]}
                      searchable
                      width={230}
                    />
                  </div>
                  {customProvider && (
                    <>
                      <IconButton
                        label={t('webssh.actions.edit')}
                        size="sm"
                        onClick={() => {
                          setProviderEditing(customProvider.id)
                          setProviderName(customProvider.label)
                          setProviderColor(customProvider.color)
                          setProviderOpen(true)
                        }}
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </IconButton>
                      <IconButton label={t('webssh.actions.delete')} size="sm" onClick={() => void removeCustomProvider()}>
                        <Trash2 size={13} aria-hidden="true" />
                      </IconButton>
                    </>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => { setProviderEditing(null); setProviderName(''); setProviderColor(''); setProviderOpen(true) }}>
                    {t('webssh.provider.add')}
                  </Button>
                </div>
              </Field>
              <Field label={t('webssh.host.icon')}>
                <div className="flex items-center gap-1.5">
                  <HostIcon host={{ name: draft.name || 'H', provider: draft.provider, iconKind: draft.iconKind, iconValue: draft.iconValue, iconUrl: draft.iconUrl }} providers={providers} size={28} />
                  <Button size="sm" variant="secondary" onClick={() => setIconOpen(true)}>{t('webssh.icon.choose')}</Button>
                </div>
              </Field>
            </div>
            <div className="grid grid-cols-[1fr_92px] gap-3">
              <Field label={t('webssh.host.address')} required>
                <Input value={draft.host} onChange={(event) => patch({ host: event.target.value })} placeholder="example.com" spellCheck={false} />
              </Field>
              <Field label={t('webssh.host.port')}>
                <Input value={draft.port} inputMode="numeric" onChange={(event) => patch({ port: event.target.value.replace(/[^0-9]/g, '') })} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('webssh.host.username')} required>
                <Input value={draft.username} onChange={(event) => patch({ username: event.target.value })} spellCheck={false} />
              </Field>
              <Field label={t('webssh.host.group')}>
                <Select value={draft.groupId} onChange={(event) => patch({ groupId: event.target.value })}>
                  <option value="">{t('webssh.group.none')}</option>
                  {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                </Select>
              </Field>
            </div>
            <Field label={t('webssh.host.auth_method')}>
              <Segmented
                value={draft.authMethod}
                onChange={(value) => patch({ authMethod: value })}
                options={[
                  { value: 'password', label: t('webssh.host.auth_password') },
                  { value: 'publickey', label: t('webssh.host.auth_key') },
                ]}
              />
            </Field>
            {draft.authMethod === 'password' ? (
              <Field label={t('webssh.host.credential')} required hint={credentials.length ? undefined : t('webssh.host.no_credentials')}>
                <div className="flex items-center gap-2">
                  <Select value={draft.credentialId} onChange={(event) => patch({ credentialId: event.target.value })} className="min-w-0 flex-1">
                    <option value="">{t('webssh.host.choose')}</option>
                    {credentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.label}</option>)}
                  </Select>
                  <Button size="sm" onClick={onOpenCredentials}>{t('webssh.host.add_credential')}</Button>
                </div>
              </Field>
            ) : (
              <Field label={t('webssh.host.key')} required hint={keys.length ? undefined : t('webssh.host.no_keys')}>
                <div className="flex items-center gap-2">
                  <Select value={draft.keyId} onChange={(event) => patch({ keyId: event.target.value })} className="min-w-0 flex-1">
                    <option value="">{t('webssh.host.choose')}</option>
                    {keys.map((key) => <option key={key.id} value={key.id}>{key.label}</option>)}
                  </Select>
                  <Button size="sm" onClick={onOpenKeys}>{t('webssh.host.import_key')}</Button>
                </div>
              </Field>
            )}
            <div className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
              <Field label={t('webssh.egress.mode.title')} hint={t('webssh.egress.mode.hint')}>
                <SelectMenu
                  label={t('webssh.egress.mode.title')}
                  value={draft.egressMode}
                  onChange={(value) => patch({ egressMode: value as '' | WebsshEgressMode })}
                  options={modeOptions}
                  width={260}
                />
              </Field>
              {usesJump && (
                <Field label={t('webssh.egress.jump_host')} hint={t('webssh.egress.jump_host.hint')}>
                  <SelectMenu
                    label={t('webssh.egress.jump_host')}
                    value={draft.jumpHostId}
                    onChange={(value) => patch({ jumpHostId: value })}
                    options={[
                      { value: '', label: t('webssh.egress.jump_host.none') },
                      ...jumpHosts.map((candidate) => ({ value: candidate.id, label: `${candidate.name} (${candidate.host})` })),
                    ]}
                    searchable
                    width={320}
                  />
                </Field>
              )}
              {usesProxy && (
                <div className="space-y-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2.5">
                  <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('webssh.egress.proxy.title')}</p>
                  <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2">
                    <Field label={t('webssh.egress.proxy.host')}>
                      <Input value={draft.proxyHost} onChange={(event) => patch({ proxyHost: event.target.value })} placeholder="proxy.example.com" spellCheck={false} />
                    </Field>
                    <Field label={t('webssh.egress.proxy.port')}>
                      <Input value={draft.proxyPort} inputMode="numeric" onChange={(event) => patch({ proxyPort: event.target.value.replace(/[^0-9]/g, '') })} />
                    </Field>
                  </div>
                  <Field label={t('webssh.egress.proxy.auth')}>
                    <Segmented
                      value={draft.proxyAuth}
                      onChange={(value) => patch({ proxyAuth: value as 'none' | 'password' })}
                      options={[
                        { value: 'none', label: t('webssh.egress.proxy.auth_none') },
                        { value: 'password', label: t('webssh.egress.proxy.auth_password') },
                      ]}
                    />
                  </Field>
                  {draft.proxyAuth === 'password' && (
                    <div className="grid grid-cols-2 gap-2">
                      <Field label={t('webssh.egress.proxy.username')}>
                        <Input value={draft.proxyUsername} onChange={(event) => patch({ proxyUsername: event.target.value })} spellCheck={false} />
                      </Field>
                      <Field label={t('webssh.egress.proxy.credential')}>
                        <Select value={draft.proxyCredentialId} onChange={(event) => patch({ proxyCredentialId: event.target.value })}>
                          <option value="">{t('webssh.egress.proxy.credential_choose')}</option>
                          {credentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.label}</option>)}
                        </Select>
                      </Field>
                    </div>
                  )}
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('webssh.egress.proxy.allowlist_hint')}</p>
                </div>
              )}
              <Field label={t('webssh.egress.fallback.enabled')}>
                <Segmented
                  value={draft.fallbackEnabled || 'inherit'}
                  onChange={(value) => patch({ fallbackEnabled: value === 'inherit' ? '' : value as 'on' | 'off' })}
                  options={[
                    { value: 'inherit', label: t('webssh.egress.fallback.inherit') },
                    { value: 'on', label: t('webssh.egress.fallback.on') },
                    { value: 'off', label: t('webssh.egress.fallback.off') },
                  ]}
                />
              </Field>
              <Field label={t('webssh.egress.fallback.mode')}>
                <SelectMenu
                  label={t('webssh.egress.fallback.mode')}
                  value={draft.fallbackMode}
                  onChange={(value) => patch({ fallbackMode: value as '' | WebsshEgressMode })}
                  options={fallbackModeOptions}
                  width={260}
                />
              </Field>
              <div className="border-t border-[var(--border-subtle)] pt-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{t('webssh.egress.region.title')}</p>
                  <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('webssh.egress.region.hint')}</p>
                </div>
                {rememberedRegion && (
                  <span className="shrink-0 rounded-full bg-[var(--bg-sunken)] px-2 py-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                    {t('webssh.egress.region.remembered', { region: regionLabel(rememberedRegion) })}
                  </span>
                )}
              </div>
              <Segmented
                value={regionMode}
                onChange={(value) => patch({
                  egressRegion: value === 'inherit'
                    ? ''
                    : value === 'auto'
                      ? 'auto'
                      : (manualRegion ?? rememberedRegion ?? 'apac'),
                })}
                options={[
                  { value: 'inherit', label: t('webssh.egress.region.inherit') },
                  { value: 'auto', label: t('webssh.egress.region.auto') },
                  { value: 'manual', label: t('webssh.egress.region.manual') },
                ]}
              />
              {regionMode === 'manual' && (
                <Field label={t('webssh.egress.region.select')}>
                  <SelectMenu
                    label={t('webssh.egress.region.select')}
                    value={manualRegion ?? ''}
                    onChange={(value) => patch({ egressRegion: value as WebsshRegionHint })}
                    options={regionChoices}
                    searchable
                    width={260}
                  />
                </Field>
              )}
              {regionMode === 'inherit' && (
                <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('webssh.egress.region.inherit_hint')}</p>
              )}
              {regionMode === 'auto' && (
                <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('webssh.egress.region.auto_hint')}</p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={() => void runProbe()} disabled={!host || probing} loading={probing}>
                  {t('webssh.egress.test.run')}
                </Button>
                {!host && <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('webssh.egress.test.save_first')}</span>}
                {probing && <Spinner size={12} />}
              </div>
              {probeError && <p role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{probeError}</p>}
              {probeResults.length > 0 && (
                <div className="space-y-1.5">
                  {probeResults.map((result) => (
                    <div key={result.region} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 flex-1 text-[length:var(--text-11-5)] font-medium text-[var(--text-primary)]">{regionLabel(result.region)}</span>
                        <span className={result.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]'}>
                          {result.ok ? t('webssh.egress.test.ok') : t('webssh.egress.test.failed')}
                        </span>
                        {result.ok && (
                          <Button size="sm" variant="secondary" onClick={() => patch({ egressRegion: result.region })}>
                            {t('webssh.egress.test.use')}
                          </Button>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {result.steps.map((step, index) => (
                          <span key={`${step.phase}-${index}`} className={step.ok ? undefined : 'text-[var(--danger)]'}>
                            {probeStepLabel(step.phase)} {t('webssh.egress.test.step_ms', { ms: step.elapsedMs })}
                            {step.detail === 'no_forward_rule' ? ` · ${t('webssh.egress.test.forward_skipped')}` : ''}
                          </span>
                        ))}
                      </div>
                      {result.failure && <p className="mt-1 text-[length:var(--text-11)] text-[var(--danger)]">{result.failure.message}</p>}
                    </div>
                  ))}
                </div>
              )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('webssh.host.term_type')}>
                <Input value={draft.termType} onChange={(event) => patch({ termType: event.target.value })} spellCheck={false} />
              </Field>
              <Field label={t('webssh.host.color')}>
                <div className="flex items-center gap-2">
                  <ColorWheelTrigger
                    value={draft.color || null}
                    label={t('webssh.host.color')}
                    onChange={(value) => patch({ color: value })}
                    onCommit={(value) => patch({ color: value })}
                  />
                  <Input value={draft.color} onChange={(event) => patch({ color: event.target.value })} placeholder={COLOR_EXAMPLE_PLACEHOLDER} spellCheck={false} className="min-w-0 flex-1" />
                </div>
              </Field>
            </div>
            <Field label={t('webssh.host.initial_command')} hint={t('webssh.host.optional')}>
              <Input value={draft.initialCommand} onChange={(event) => patch({ initialCommand: event.target.value })} spellCheck={false} maxLength={512} />
            </Field>
            <Field label={t('webssh.host.tags')} hint={t('webssh.host.tags_hint')}>
              <Input value={draft.tags} onChange={(event) => patch({ tags: event.target.value })} />
            </Field>
            <Field label={t('webssh.host.notes')}>
              <Textarea value={draft.notes} onChange={(event) => patch({ notes: event.target.value })} rows={3} maxLength={2000} />
            </Field>
            <label className="flex items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2">
              <span className="text-[length:var(--text-12-5)] text-[var(--text-secondary)]">{t('webssh.host.favorite')}</span>
              <Switch checked={draft.favorite} onChange={(next) => patch({ favorite: next })} label={t('webssh.host.favorite')} />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2">
              <span className="text-[length:var(--text-12-5)] text-[var(--text-secondary)]">{t('webssh.host.pinned')}</span>
              <Switch checked={draft.pinned} onChange={(next) => patch({ pinned: next })} label={t('webssh.host.pinned')} />
            </label>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
      </div>
    </Modal>
    <>
      <HostIconPicker
        open={iconOpen}
        host={host}
        providers={providers}
        onClose={() => setIconOpen(false)}
        onPick={(kind, value) => patch({ iconKind: kind, iconValue: value })}
        onUploaded={(updated) => patch({ iconKind: updated.iconKind, iconValue: updated.iconValue, iconUrl: updated.iconUrl })}
      />
      <Modal
        open={providerOpen}
        onClose={() => setProviderOpen(false)}
        title={providerEditing ? t('webssh.actions.edit') : t('webssh.provider.new_title')}
        width={400}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setProviderOpen(false)}>{t('webssh.actions.cancel')}</Button>
            <Button
              variant="primary"
              disabled={!providerName.trim()}
              onClick={() => {
                const name = providerName.trim()
                const request = providerEditing
                  ? websshApi.updateProvider(providerEditing, { label: name, color: providerColor })
                  : websshApi.createProvider({ label: name, color: providerColor })
                request
                  .then((provider) => {
                    onProvidersChanged()
                    patch({ provider: provider.id })
                    setProviderOpen(false)
                  })
                  .catch((caught: unknown) => setError(caught instanceof ApiError ? caught.message : t('webssh.error.generic')))
              }}
            >
              {t('webssh.actions.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={t('webssh.provider.name')} required>
            <Input autoFocus value={providerName} onChange={(event) => setProviderName(event.target.value)} maxLength={40} />
          </Field>
          <Field label={t('webssh.provider.color')}>
            <div className="flex items-center gap-2">
              <ColorWheelTrigger value={providerColor || null} label={t('webssh.provider.color')} onChange={setProviderColor} onCommit={setProviderColor} />
              <Input value={providerColor} onChange={(event) => setProviderColor(event.target.value)} placeholder={COLOR_EXAMPLE_PLACEHOLDER} className="min-w-0 flex-1" />
            </div>
          </Field>
        </div>
      </Modal>
    </>
    </>
  )
}
