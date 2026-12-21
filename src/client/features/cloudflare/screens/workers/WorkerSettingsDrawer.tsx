/**
 * A Worker's settings: variables and secrets, cron triggers, custom domains, workers.dev, script
 * settings, routes, source and deployment history.
 *
 * Each tab loads its own slice of Cloudflare's API when the drawer opens. Saving a plain variable is
 * a redeploy (Cloudflare has no variable-only endpoint); a secret goes through the secrets endpoint.
 * The drawer keeps the two paths distinct so a secret is never written as plain text.
 */
import { useEffect, useMemo, useState } from 'react'
import { confirm } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { t as uiT } from '../../../../lib/i18n'
import { cfErrorText } from '../../api/client'
import { workersApi, type DeployVarInput, type WorkerCronSchedule, type WorkerDeployment, type WorkerDomain, type WorkerRoute, type WorkerSecret, type WorkerSettings, type WorkerSubdomain, type ZoneOption } from '../../api/workers'
import { useCfT } from '../../i18n'
import { stringifyOrPretty } from '../../lib/format'
import { CRON_PRESETS, deploymentList } from './worker-settings-support'
import type { SecretRow, SettingsTab } from './worker-settings-support'
import { WorkerSettingsDrawerView } from './WorkerSettingsDrawerView'
export function WorkerSettingsDrawer({
  open,
  onClose,
  accountId,
  name,
}: {
  open: boolean
  onClose: () => void
  accountId: string
  name: string
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [tab, setTab] = useState<SettingsTab>('secrets')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const [secrets, setSecrets] = useState<SecretRow[]>([])
  const [secretModal, setSecretModal] = useState(false)
  const [secretEditing, setSecretEditing] = useState(false)
  const [secretForm, setSecretForm] = useState<{ name: string; type: 'plain_text' | 'secret_text'; value: string }>({
    name: '',
    type: 'plain_text',
    value: '',
  })
  const [saving, setSaving] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkText, setBulkText] = useState('')

  const [schedules, setSchedules] = useState<WorkerCronSchedule[]>([])
  const [cronExpressions, setCronExpressions] = useState<string[]>([])
  const [cronPreset, setCronPreset] = useState('')
  const [showCronFields, setShowCronFields] = useState(false)
  const [cronMin, setCronMin] = useState('*')
  const [cronHour, setCronHour] = useState('*')
  const [cronDay, setCronDay] = useState('*')
  const [cronMon, setCronMon] = useState('*')
  const [cronDow, setCronDow] = useState('*')

  const [zones, setZones] = useState<ZoneOption[]>([])
  const [domains, setDomains] = useState<WorkerDomain[]>([])
  const [domainModal, setDomainModal] = useState(false)
  const [domainZone, setDomainZone] = useState('')
  const [domainSub, setDomainSub] = useState('')
  const [domainEnvironment, setDomainEnvironment] = useState('production')

  const [subdomain, setSubdomain] = useState<WorkerSubdomain | null>(null)
  const [settings, setSettings] = useState<WorkerSettings | null>(null)
  const [tagDraft, setTagDraft] = useState('')

  const [routes, setRoutes] = useState<WorkerRoute[]>([])
  const [routeZoneId, setRouteZoneId] = useState('')
  const [routeModal, setRouteModal] = useState(false)
  const [routeForm, setRouteForm] = useState({ zoneId: '', pattern: '' })

  const [content, setContent] = useState('')
  const [contentLoading, setContentLoading] = useState(false)
  const [deployments, setDeployments] = useState<WorkerDeployment[]>([])
  const [envSyncOpen, setEnvSyncOpen] = useState(false)

  const builtCron = `${cronMin} ${cronHour} ${cronDay} ${cronMon} ${cronDow}`

  const zoneOptions = useMemo(
    () => zones.map((zone) => ({ value: zone.id, label: `${zone.name}${zone.status ? ` (${zone.status})` : ''}` })),
    [zones],
  )

  function describeCron(cron: string): string {
    const preset = CRON_PRESETS.find((item) => item.value === cron)
    if (preset) return t(preset.key)
    const parts = cron.trim().split(/\s+/)
    if (parts.length !== 5) return ''
    const labels = [
      t('cloudflare.worker_settings.minute'),
      t('cloudflare.worker_settings.hour'),
      t('cloudflare.worker_settings.day'),
      t('cloudflare.worker_settings.month'),
      t('cloudflare.worker_settings.week'),
    ]
    const described = parts
      .map((part, index) => (part === '*' ? '' : `${labels[index]}${part}`))
      .filter(Boolean)
    return described.join(' ')
  }

  async function loadSecrets(): Promise<void> {
    const [config, secretList] = await Promise.all([
      workersApi.getWorkerConfig(accountId, name),
      workersApi.getSecrets(accountId, name),
    ])
    const rows: SecretRow[] = config.vars.map((variable) => ({
      name: variable.name,
      type: variable.secret ? 'secret_text' : 'plain_text',
      value: variable.value,
    }))
    for (const secret of secretList as WorkerSecret[]) {
      if (!rows.some((row) => row.name === secret.name)) {
        rows.push({ name: secret.name, type: 'secret_text', value: '' })
      }
    }
    setSecrets(rows)
  }

  async function loadSchedules(): Promise<void> {
    const answer = await workersApi.getSchedules(accountId, name)
    const list = answer.schedules ?? []
    setSchedules(list)
    setCronExpressions(list.map((item) => item.cron))
  }

  async function ensureZones(): Promise<ZoneOption[]> {
    if (zones.length > 0) return zones
    const list = await workersApi.getZones(accountId)
    setZones(list)
    return list
  }

  async function loadDomains(): Promise<void> {
    setDomains(await workersApi.getDomains(accountId, name))
  }

  async function loadSubdomain(): Promise<void> {
    setSubdomain(await workersApi.getSubdomain(accountId, name))
  }

  async function loadSettings(): Promise<void> {
    setSettings(await workersApi.getSettings(accountId, name))
  }

  async function loadDeployments(): Promise<void> {
    setDeployments(deploymentList(await workersApi.getDeployments(accountId, name)))
  }

  async function deleteDeployment(deployment: WorkerDeployment): Promise<void> {
    if (!deployment.id) return
    const ok = await confirm({
      title: t('cloudflare.worker_settings.delete_deployment'),
      description: t('cloudflare.worker_settings.delete_deployment_confirm', { id: deployment.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setSaving(true)
    try {
      await workersApi.deleteDeployment(accountId, name, deployment.id)
      toast({ title: t('cloudflare.worker_settings.msg.deployment_deleted'), tone: 'success' })
      await loadDeployments()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function loadContent(): Promise<void> {
    setContentLoading(true)
    try {
      setContent(stringifyOrPretty(await workersApi.getContent(accountId, name)))
    } catch (reason) {
      setContent(t('cloudflare.worker_settings.msg.load_failed', { error: cfErrorText(reason) }))
    } finally {
      setContentLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setTab('secrets')
    setError('')
    setZones([])
    setSchedules([])
    setDomains([])
    setSubdomain(null)
    setSettings(null)
    setRoutes([])
    setContent('')
    setDeployments([])
    setLoading(true)
    void (async () => {
      const jobs: Array<Promise<void>> = [
        loadSecrets(), loadSchedules(), loadDomains(), loadSubdomain(), loadSettings(), loadDeployments(),
      ]
      const results = await Promise.allSettled(jobs)
      if (cancelled) return
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failure) setError(cfErrorText(failure.reason))
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
    // The loaders are intentionally re-run only when the drawer opens on another worker.

  }, [open, accountId, name])

  function openSecretModal(row?: SecretRow): void {
    setSecretEditing(Boolean(row))
    setSecretForm({
      name: row?.name ?? '',
      type: row?.type ?? 'plain_text',
      value: row?.type === 'secret_text' ? '' : row?.value ?? '',
    })
    setSecretModal(true)
  }

  async function saveSecret(): Promise<void> {
    if (!secretForm.name.trim()) {
      toast({ title: t('cloudflare.worker_settings.msg.name_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      if (secretForm.type === 'secret_text') {
        if (!secretForm.value) throw new Error(t('cloudflare.worker_settings.msg.at_least_one_secret'))
        await workersApi.updateSecret(accountId, name, secretForm.name.trim(), 'secret_text', secretForm.value)
        toast({ title: t('cloudflare.worker_settings.msg.secret_saved'), tone: 'success' })
      } else {
        const config = await workersApi.getWorkerConfig(accountId, name)
        const nextVars: DeployVarInput[] = config.vars
          .filter((variable) => variable.name !== secretForm.name.trim())
          .map((variable) => ({
            name: variable.name,
            value: variable.secret ? '' : variable.value,
            secret: variable.secret,
            keep: variable.secret,
          }))
        nextVars.push({ name: secretForm.name.trim(), value: secretForm.value, secret: false })
        const answer = await workersApi.batchDeploy(
          [{ accountId, workerName: name }],
          { vars: nextVars, isRedeploy: true },
        )
        if (answer.failed > 0) {
          throw new Error(answer.results[0]?.error ?? t('cloudflare.worker_settings.msg.save_failed'))
        }
        toast({ title: t('cloudflare.worker_settings.msg.var_saved'), tone: 'success' })
      }
      setSecretModal(false)
      await loadSecrets()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function saveBulkSecrets(): Promise<void> {
    const lines = bulkText.split('\n')
    const set: Record<string, string> = {}
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim()
      if (!line || line.startsWith('#')) continue
      const separator = line.indexOf('=')
      const key = separator > 0 ? line.slice(0, separator).trim() : ''
      if (!key || !/^[A-Za-z0-9_]{1,255}$/.test(key)) {
        toast({
          title: t('cloudflare.worker_settings.msg.bulk_invalid_line', { line: index + 1 }),
          tone: 'warning',
        })
        return
      }
      set[key] = line.slice(separator + 1)
    }
    const count = Object.keys(set).length
    if (count === 0) {
      toast({ title: t('cloudflare.worker_settings.msg.bulk_empty'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      await workersApi.bulkSecrets(accountId, name, { set })
      toast({ title: t('cloudflare.worker_settings.msg.bulk_saved', { count }), tone: 'success' })
      setBulkOpen(false)
      setBulkText('')
      await loadSecrets()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function deleteSecret(row: SecretRow): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: row.type === 'secret_text' ? t('cloudflare.worker_settings.secret_text_label') : t('cloudflare.workers.env_vars.plain_label'),
        name: row.name,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setSaving(true)
    try {
      if (row.type === 'secret_text') {
        await workersApi.deleteSecret(accountId, name, row.name)
        toast({ title: t('cloudflare.worker_settings.msg.secret_deleted'), tone: 'success' })
      } else {
        const config = await workersApi.getWorkerConfig(accountId, name)
        const nextVars: DeployVarInput[] = config.vars
          .filter((variable) => variable.name !== row.name)
          .map((variable) => ({
            name: variable.name,
            value: variable.secret ? '' : variable.value,
            secret: variable.secret,
            keep: variable.secret,
          }))
        const answer = await workersApi.batchDeploy(
          [{ accountId, workerName: name }],
          { vars: nextVars, isRedeploy: true },
        )
        if (answer.failed > 0) {
          throw new Error(answer.results[0]?.error ?? t('cloudflare.worker_settings.msg.save_failed'))
        }
        toast({ title: t('cloudflare.worker_settings.msg.var_deleted'), tone: 'success' })
      }
      await loadSecrets()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  function applyPreset(value: string): void {
    setCronPreset(value)
    const parts = value.split(' ')
    setCronMin(parts[0] ?? '*')
    setCronHour(parts[1] ?? '*')
    setCronDay(parts[2] ?? '*')
    setCronMon(parts[3] ?? '*')
    setCronDow(parts[4] ?? '*')
    setShowCronFields(true)
  }

  function addCron(): void {
    if (!cronExpressions.includes(builtCron)) {
      setCronExpressions((current) => [...current, builtCron])
    }
  }

  async function saveSchedules(): Promise<void> {
    setSaving(true)
    try {
      await workersApi.updateSchedules(accountId, name, cronExpressions)
      toast({ title: t('cloudflare.worker_settings.msg.schedules_saved'), tone: 'success' })
      await loadSchedules()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function openDomainModal(): Promise<void> {
    setDomainZone('')
    setDomainSub('')
    setDomainEnvironment('production')
    setDomainModal(true)
    setError('')
    try {
      await ensureZones()
    } catch (reason) {
      setError(cfErrorText(reason))
    }
  }

  async function addDomain(): Promise<void> {
    const hostname = domainSub.trim() ? `${domainSub.trim()}.${domainZone}` : domainZone
    if (!hostname) {
      toast({ title: t('cloudflare.worker_settings.msg.domain_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      await workersApi.createDomain(accountId, name, hostname, domainEnvironment)
      toast({ title: t('cloudflare.worker_settings.msg.domain_added'), tone: 'success' })
      setDomainModal(false)
      await loadDomains()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function deleteDomain(row: WorkerDomain): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: t('cloudflare.worker_settings.domain'),
        name: row.hostname,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await workersApi.deleteDomain(accountId, name, row.id)
      toast({ title: t('cloudflare.worker_settings.msg.domain_deleted'), tone: 'success' })
      await loadDomains()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  async function toggleSubdomain(next: boolean): Promise<void> {
    setSaving(true)
    try {
      await workersApi.setSubdomain(accountId, name, next)
      toast({
        title: next
          ? t('cloudflare.worker_settings.msg.subdomain_enabled')
          : t('cloudflare.worker_settings.msg.subdomain_disabled'),
        tone: 'success',
      })
      await loadSubdomain()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function updateSetting(patch: Record<string, unknown>): Promise<void> {
    try {
      await workersApi.updateSettings(accountId, name, patch)
      toast({ title: t('cloudflare.worker_settings.msg.settings_updated'), tone: 'success' })
      await loadSettings()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  async function addTag(): Promise<void> {
    const tag = tagDraft.trim()
    if (!tag) return
    const tags = [...(settings?.tags ?? []), tag]
    setTagDraft('')
    await updateSetting({ tags })
  }

  async function removeTag(tag: string): Promise<void> {
    await updateSetting({ tags: (settings?.tags ?? []).filter((item) => item !== tag) })
  }

  async function loadZonesForRoutes(): Promise<void> {
    setError('')
    try {
      await ensureZones()
    } catch (reason) {
      setError(cfErrorText(reason))
    }
  }

  async function loadRoutes(): Promise<void> {
    if (!routeZoneId) {
      toast({ title: t('cloudflare.worker_settings.msg.zone_required'), tone: 'warning' })
      return
    }
    setError('')
    try {
      setRoutes(await workersApi.getRoutes(accountId, name, routeZoneId))
    } catch (reason) {
      setError(cfErrorText(reason))
    }
  }

  async function openRouteModal(): Promise<void> {
    setRouteForm({ zoneId: routeZoneId, pattern: '' })
    setRouteModal(true)
    await loadZonesForRoutes()
  }

  async function addRoute(): Promise<void> {
    if (!routeForm.zoneId || !routeForm.pattern.trim()) {
      toast({ title: t('cloudflare.worker_settings.msg.info_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      const zoneId = routeForm.zoneId
      await workersApi.createRoute(accountId, name, zoneId, routeForm.pattern.trim())
      toast({ title: t('cloudflare.worker_settings.msg.route_added'), tone: 'success' })
      setRouteZoneId(zoneId)
      setRouteModal(false)
      setRouteForm({ zoneId: '', pattern: '' })
      setRoutes(await workersApi.getRoutes(accountId, name, zoneId))
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.save_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function deleteRoute(row: WorkerRoute): Promise<void> {
    if (!routeZoneId) return
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: t('cloudflare.worker_settings.tabs.routes'),
        name: row.pattern,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await workersApi.deleteRoute(accountId, name, row.id, routeZoneId)
      toast({ title: t('cloudflare.worker_settings.msg.route_deleted'), tone: 'success' })
      await loadRoutes()
    } catch (reason) {
      toast({
        title: t('cloudflare.worker_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  const tabItems: Array<{ id: SettingsTab; label: string }> = [
    { id: 'secrets', label: t('cloudflare.worker_settings.tabs.secrets') },
    { id: 'schedules', label: t('cloudflare.worker_settings.tabs.schedules') },
    { id: 'domains', label: t('cloudflare.worker_settings.tabs.domains') },
    { id: 'subdomain', label: t('cloudflare.worker_settings.tabs.subdomain') },
    { id: 'settings', label: t('cloudflare.worker_settings.tabs.settings') },
    { id: 'routes', label: t('cloudflare.worker_settings.tabs.routes') },
    { id: 'source', label: t('cloudflare.worker_settings.tabs.source') },
    { id: 'deployments', label: t('cloudflare.worker_settings.tabs.deployments') },
  ]

  function onTabChange(next: SettingsTab): void {
    setTab(next)
    if (next === 'routes') void loadZonesForRoutes()
    if (next === 'source' && !content) void loadContent()
  }

  return <WorkerSettingsDrawerView open={open} onClose={onClose} t={t} tab={tab} saving={saving} saveSchedules={saveSchedules} tabItems={tabItems} onTabChange={onTabChange} error={error} loading={loading} setEnvSyncOpen={setEnvSyncOpen} setBulkText={setBulkText} setBulkOpen={setBulkOpen} openSecretModal={openSecretModal} secrets={secrets} deleteSecret={deleteSecret} schedules={schedules} describeCron={describeCron} cronPreset={cronPreset} applyPreset={applyPreset} setShowCronFields={setShowCronFields} showCronFields={showCronFields} cronMin={cronMin} setCronMin={setCronMin} cronHour={cronHour} setCronHour={setCronHour} cronDay={cronDay} setCronDay={setCronDay} cronMon={cronMon} setCronMon={setCronMon} cronDow={cronDow} setCronDow={setCronDow} setCronPreset={setCronPreset} builtCron={builtCron} cronExpressions={cronExpressions} addCron={addCron} setCronExpressions={setCronExpressions} openDomainModal={openDomainModal} domains={domains} deleteDomain={deleteDomain} subdomain={subdomain} toggleSubdomain={toggleSubdomain} settings={settings} updateSetting={updateSetting} removeTag={removeTag} tagDraft={tagDraft} setTagDraft={setTagDraft} addTag={addTag} routeZoneId={routeZoneId} zoneOptions={zoneOptions} setRouteZoneId={setRouteZoneId} loadRoutes={loadRoutes} openRouteModal={openRouteModal} routes={routes} deleteRoute={deleteRoute} contentLoading={contentLoading} loadContent={loadContent} content={content} loadDeployments={loadDeployments} deployments={deployments} deleteDeployment={deleteDeployment} secretModal={secretModal} secretEditing={secretEditing} secretForm={secretForm} setSecretForm={setSecretForm} setSecretModal={setSecretModal} saveSecret={saveSecret} bulkOpen={bulkOpen} bulkText={bulkText} saveBulkSecrets={saveBulkSecrets} domainModal={domainModal} domainZone={domainZone} domainSub={domainSub} domainEnvironment={domainEnvironment} setDomainModal={setDomainModal} addDomain={addDomain} setDomainZone={setDomainZone} setDomainSub={setDomainSub} setDomainEnvironment={setDomainEnvironment} routeModal={routeModal} routeForm={routeForm} zones={zones} setRouteModal={setRouteModal} addRoute={addRoute} setRouteForm={setRouteForm} envSyncOpen={envSyncOpen} accountId={accountId} name={name} loadSecrets={loadSecrets} />;
}

