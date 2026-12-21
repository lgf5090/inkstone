/**
 * A Pages project's settings: information, custom domains, environment variables, resource bindings
 * and deployment history.
 *
 * Pages keeps environment and binding configuration under `deployment_configs`, once for production
 * and once for preview. Every write here merges into the existing section rather than replacing it,
 * because a form that sends only its own fields would delete the rest of the project's configuration.
 */
import { useEffect, useMemo, useState } from 'react'
import { confirm } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { t as uiT } from '../../../../lib/i18n'
import { cfErrorText } from '../../api/client'
import { workersApi, type D1Database, type KvNamespace, type PagesDeployment, type PagesDeploymentLog, type PagesDomain, type PagesEnvVar, type PagesProject, type R2Bucket, type ZoneOption } from '../../api/workers'
import { useCfT } from '../../i18n'
import { PAGE_SIZE, pagesEnvDeletePatch, parseBindings } from './pages-settings-support'
export { pagesEnvDeletePatch } from './pages-settings-support'
import type { BindingRow, BindingTypeKey, PagesTab } from './pages-settings-support'
import { PagesSettingsDrawerView } from './PagesSettingsDrawerView'
export function PagesSettingsDrawer({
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
  const [tab, setTab] = useState<PagesTab>('info')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [project, setProject] = useState<PagesProject | null>(null)
  const [domains, setDomains] = useState<PagesDomain[]>([])
  const [deployments, setDeployments] = useState<PagesDeployment[]>([])
  const [zones, setZones] = useState<ZoneOption[]>([])
  const [saving, setSaving] = useState(false)

  const [domainModal, setDomainModal] = useState(false)
  const [domainZone, setDomainZone] = useState('')
  const [domainSub, setDomainSub] = useState('')

  const [envModal, setEnvModal] = useState(false)
  const [envEditing, setEnvEditing] = useState(false)
  const [envForm, setEnvForm] = useState<{ name: string; value: string; type: 'plain_text' | 'secret_text' }>({
    name: '',
    value: '',
    type: 'plain_text',
  })

  const [bindingModal, setBindingModal] = useState(false)
  const [bindingType, setBindingType] = useState<BindingTypeKey>('kv_namespaces')
  const [bindingName, setBindingName] = useState('')
  const [bindingResource, setBindingResource] = useState('')
  const [bindingOptions, setBindingOptions] = useState<Array<{ value: string; label: string }>>([])
  const [r2Disabled, setR2Disabled] = useState(false)

  const [selectedDeployments, setSelectedDeployments] = useState<string[]>([])
  const [deploymentPage, setDeploymentPage] = useState(1)
  const [deploymentAction, setDeploymentAction] = useState('')
  const [buildModal, setBuildModal] = useState(false)
  const [buildBranch, setBuildBranch] = useState('')
  const [logDeployment, setLogDeployment] = useState<PagesDeployment | null>(null)
  const [logLines, setLogLines] = useState<PagesDeploymentLog[]>([])
  const [logLoading, setLogLoading] = useState(false)
  const [logError, setLogError] = useState('')
  const [buildCommand, setBuildCommand] = useState('')
  const [buildOutput, setBuildOutput] = useState('')
  const [buildRoot, setBuildRoot] = useState('')

  const production = project?.deployment_configs?.production
  const envVars = useMemo(() => {
    const entries = Object.entries(production?.env_vars ?? {})
    return entries.map(([key, value]) => ({
      name: key,
      type: value?.type === 'secret_text' ? 'secret_text' as const : 'plain_text' as const,
      value: value?.type === 'plain_text' ? value.value ?? '' : '******',
    }))
  }, [production])
  const bindings = useMemo(() => parseBindings(production), [production])

  const zoneOptions = useMemo(
    () => zones.map((zone) => ({ value: zone.name, label: `${zone.name}${zone.status ? ` (${zone.status})` : ''}` })),
    [zones],
  )

  const pageCount = Math.max(1, Math.ceil(deployments.length / PAGE_SIZE))
  const pageRows = deployments.slice((deploymentPage - 1) * PAGE_SIZE, deploymentPage * PAGE_SIZE)
  const selectedProduction = deployments
    .filter((deployment) => selectedDeployments.includes(deployment.id) && deployment.environment === 'production')
    .length

  async function loadProject(): Promise<void> {
    const answer = await workersApi.getPagesProject(accountId, name)
    setProject(answer)
    const config = answer.build_config && typeof answer.build_config === 'object'
      ? answer.build_config as Record<string, unknown>
      : {}
    setBuildCommand(typeof config.build_command === 'string' ? config.build_command : '')
    setBuildOutput(typeof config.destination_dir === 'string' ? config.destination_dir : '')
    setBuildRoot(typeof config.root_dir === 'string' ? config.root_dir : '')
  }

  async function saveBuildConfig(): Promise<void> {
    setSaving(true)
    try {
      await workersApi.editPagesProject(accountId, name, {
        build_config: {
          build_command: buildCommand.trim(),
          destination_dir: buildOutput.trim(),
          root_dir: buildRoot.trim(),
        },
      })
      toast({ title: t('cloudflare.pages_settings.msg.build_config_saved'), tone: 'success' })
      await loadProject()
    } catch (reason) {
      toast({
        title: t('cloudflare.pages_settings.msg.build_config_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  async function loadDomains(): Promise<void> {
    setDomains(await workersApi.getPagesDomains(accountId, name))
  }

  async function loadDeployments(): Promise<void> {
    const answer = await workersApi.getPagesDeployments(accountId, name)
    setDeployments(Array.isArray(answer) ? answer : [])
    setSelectedDeployments([])
    setDeploymentPage(1)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setTab('info')
    setError('')
    setProject(null)
    setDomains([])
    setDeployments([])
    setZones([])
    setSelectedDeployments([])
    setDeploymentPage(1)
    setLoading(true)
    void (async () => {
      const results = await Promise.allSettled([loadProject(), loadDomains(), loadDeployments()])
      if (cancelled) return
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failure) setError(cfErrorText(failure.reason))
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
    // The loaders read accountId/name; reopening on another project is the only reason to reload.

  }, [open, accountId, name])

  async function ensureZones(): Promise<void> {
    if (zones.length > 0) return
    setZones(await workersApi.getZones(accountId))
  }

  async function openDomainModal(): Promise<void> {
    setDomainZone('')
    setDomainSub('')
    setDomainModal(true)
    try {
      await ensureZones()
    } catch (reason) {
      setError(cfErrorText(reason))
    }
  }

  async function addDomain(): Promise<void> {
    const hostname = domainSub.trim() ? `${domainSub.trim()}.${domainZone}` : domainZone
    if (!hostname) {
      toast({ title: t('cloudflare.pages_settings.msg.domain_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      await workersApi.addPagesDomain(accountId, name, hostname)
      toast({ title: t('cloudflare.pages_settings.msg.domain_added'), tone: 'success' })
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

  async function removeDomain(row: PagesDomain): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: t('cloudflare.pages_settings.domain'),
        name: row.name,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await workersApi.removePagesDomain(accountId, name, row.name)
      toast({ title: t('cloudflare.pages_settings.msg.domain_deleted'), tone: 'success' })
      await loadDomains()
    } catch (reason) {
      toast({
        title: t('cloudflare.pages_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  function openEnvModal(row?: { name: string; type: 'plain_text' | 'secret_text'; value: string }): void {
    setEnvEditing(Boolean(row))
    setEnvForm({
      name: row?.name ?? '',
      type: row?.type ?? 'plain_text',
      value: row?.type === 'plain_text' ? row.value : '',
    })
    setEnvModal(true)
  }

  async function saveEnv(): Promise<void> {
    if (!envForm.name.trim()) {
      toast({ title: t('cloudflare.pages_settings.msg.var_name_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      const current = await workersApi.getPagesProject(accountId, name)
      const prod = current.deployment_configs?.production ?? {}
      const preview = current.deployment_configs?.preview ?? {}
      const prodVars = { ...(prod.env_vars ?? {}) }
      const previewVars = { ...(preview.env_vars ?? {}) }
      const value: PagesEnvVar = {
        type: envForm.type,
        value: envForm.value,
      }
      prodVars[envForm.name.trim()] = value
      previewVars[envForm.name.trim()] = value
      await workersApi.editPagesProject(accountId, name, {
        deployment_configs: {
          production: { ...prod, env_vars: prodVars },
          preview: { ...preview, env_vars: previewVars },
        },
      })
      toast({ title: t('cloudflare.pages_settings.msg.var_saved'), tone: 'success' })
      setEnvModal(false)
      await loadProject()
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

  async function deleteEnv(row: { name: string }): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: t('cloudflare.pages_settings.var_name'),
        name: row.name,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      const current = await workersApi.getPagesProject(accountId, name)
      const prod = current.deployment_configs?.production ?? {}
      const preview = current.deployment_configs?.preview ?? {}
      await workersApi.editPagesProject(accountId, name, {
        deployment_configs: pagesEnvDeletePatch(prod, preview, row.name),
      })
      toast({ title: t('cloudflare.pages_settings.msg.var_deleted'), tone: 'success' })
      await loadProject()
    } catch (reason) {
      toast({
        title: t('cloudflare.pages_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  async function loadBindingResources(type: BindingTypeKey): Promise<void> {
    setBindingResource('')
    setBindingOptions([])
    setR2Disabled(false)
    try {
      if (type === 'kv_namespaces') {
        const list = await workersApi.getKvNamespaces(accountId) as KvNamespace[]
        setBindingOptions(list.map((item) => ({ value: item.id, label: item.title || item.id })))
      } else if (type === 'd1_databases') {
        const list = await workersApi.getD1Databases(accountId) as D1Database[]
        setBindingOptions(list.map((item) => ({
          value: item.uuid || item.name || '',
          label: item.name || item.uuid || '',
        })))
      } else if (type === 'r2_buckets') {
        const answer = await workersApi.getR2Buckets(accountId)
        setR2Disabled(answer.r2_not_enabled)
        setBindingOptions(answer.buckets.map((item: R2Bucket) => ({
          value: item.name || '',
          label: item.name || '',
        })))
      }
    } catch (reason) {
      setBindingOptions([])
      setError(cfErrorText(reason))
    }
  }

  async function openBindingModal(): Promise<void> {
    setBindingType('kv_namespaces')
    setBindingName('')
    setBindingModal(true)
    await loadBindingResources('kv_namespaces')
  }

  async function addBinding(): Promise<void> {
    const nextName = bindingName.trim()
    if (!nextName) {
      toast({ title: t('cloudflare.pages_settings.msg.var_name_required'), tone: 'warning' })
      return
    }
    if (bindingType !== 'ai' && !bindingResource) {
      toast({ title: t('cloudflare.pages_settings.msg.resource_required'), tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      const current = await workersApi.getPagesProject(accountId, name)
      const prod = current.deployment_configs?.production ?? {}
      const preview = current.deployment_configs?.preview ?? {}
      const entry = bindingType === 'kv_namespaces'
        ? { namespace_id: bindingResource }
        : bindingType === 'd1_databases'
          ? { id: bindingResource }
          : bindingType === 'r2_buckets'
            ? { name: bindingResource }
            : {}
      const prodSection = { ...((prod[bindingType] ?? {}) as Record<string, unknown>), [nextName]: entry }
      const previewSection = { ...((preview[bindingType] ?? {}) as Record<string, unknown>), [nextName]: entry }
      await workersApi.updatePagesBindings(accountId, name, {
        production: { ...prod, [bindingType]: prodSection },
        preview: { ...preview, [bindingType]: previewSection },
      })
      toast({ title: t('cloudflare.pages_settings.msg.binding_added'), tone: 'success' })
      setBindingModal(false)
      await loadProject()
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

  async function deleteBinding(row: BindingRow): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: t('cloudflare.workers.table.delete_confirm', {
        type: row.typeLabel,
        name: row.name,
      }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      const current = await workersApi.getPagesProject(accountId, name)
      const prod = current.deployment_configs?.production ?? {}
      const preview = current.deployment_configs?.preview ?? {}
      const prodSection = { ...((prod[row.typeKey] ?? {}) as Record<string, unknown>) }
      const previewSection = { ...((preview[row.typeKey] ?? {}) as Record<string, unknown>) }
      delete prodSection[row.name]
      delete previewSection[row.name]
      await workersApi.updatePagesBindings(accountId, name, {
        production: {
          ...prod,
          [row.typeKey]: Object.keys(prodSection).length > 0 ? prodSection : null,
        },
        preview: {
          ...preview,
          [row.typeKey]: Object.keys(previewSection).length > 0 ? previewSection : null,
        },
      })
      toast({ title: t('cloudflare.pages_settings.msg.binding_deleted'), tone: 'success' })
      await loadProject()
    } catch (reason) {
      toast({
        title: t('cloudflare.pages_settings.msg.delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    }
  }

  function toggleDeployment(id: string): void {
    setSelectedDeployments((current) => (
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    ))
  }

  function openBuild(): void {
    setBuildBranch('')
    setBuildModal(true)
  }

  async function triggerBuild(): Promise<void> {
    setSaving(true)
    try {
      await workersApi.triggerPagesDeployment(accountId, name, buildBranch.trim() || undefined)
      toast({ title: t('cloudflare.pages_settings.msg.build_triggered'), tone: 'success' })
      setBuildModal(false)
      await loadDeployments()
    } catch (failure) {
      toast({ title: t('cloudflare.pages_settings.msg.build_failed'), description: cfErrorText(failure), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  async function openLogs(row: PagesDeployment): Promise<void> {
    setLogDeployment(row)
    setLogLines([])
    setLogError('')
    setLogLoading(true)
    try {
      const answer = await workersApi.getPagesDeploymentLogs(accountId, name, row.id)
      setLogLines(answer.data)
    } catch (failure) {
      setLogError(cfErrorText(failure))
    } finally {
      setLogLoading(false)
    }
  }

  async function retryDeployment(row: PagesDeployment): Promise<void> {
    const ok = await confirm({
      title: t('cloudflare.pages_settings.retry'),
      description: t('cloudflare.pages_settings.retry_confirm', { id: row.id }),
      confirmLabel: t('cloudflare.pages_settings.retry'),
      cancelLabel: uiT('common.cancel'),
      tone: 'default',
    })
    if (!ok) return
    setDeploymentAction(row.id)
    try {
      await workersApi.retryPagesDeployment(accountId, name, row.id)
      toast({ title: t('cloudflare.pages_settings.msg.retry_success'), tone: 'success' })
      await loadDeployments()
    } catch (failure) {
      toast({ title: t('cloudflare.pages_settings.msg.retry_failed'), description: cfErrorText(failure), tone: 'danger' })
    } finally {
      setDeploymentAction('')
    }
  }

  async function rollbackDeployment(row: PagesDeployment): Promise<void> {
    const production = row.environment === 'production'
    const ok = await confirm({
      title: t('cloudflare.pages_settings.rollback'),
      description: `${t('cloudflare.pages_settings.rollback_confirm', { id: row.id })}${
        production ? ` ${t('cloudflare.pages_settings.rollback_production_warning')}` : ''
      }`,
      confirmLabel: t('cloudflare.pages_settings.rollback'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setDeploymentAction(row.id)
    try {
      await workersApi.rollbackPagesDeployment(accountId, name, row.id)
      toast({ title: t('cloudflare.pages_settings.msg.rollback_success'), tone: 'success' })
      await loadDeployments()
    } catch (failure) {
      toast({ title: t('cloudflare.pages_settings.msg.rollback_failed'), description: cfErrorText(failure), tone: 'danger' })
    } finally {
      setDeploymentAction('')
    }
  }

  async function deleteDeployments(): Promise<void> {
    const ids = [...selectedDeployments]
    if (ids.length === 0) return
    const ok = await confirm({
      title: t('cloudflare.pages_settings.batch_delete_title'),
      description: `${t('cloudflare.pages_settings.batch_delete_confirm', { count: ids.length })}${
        selectedProduction > 0
          ? ` ${t('cloudflare.pages_settings.batch_delete_warning', { count: selectedProduction })}`
          : ''
      }`,
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setSaving(true)
    try {
      const answer = await workersApi.deletePagesDeployments(accountId, name, ids)
      if (answer.succeeded === 0) {
        toast({
          title: t('cloudflare.pages_settings.msg.batch_delete_all_failed', {
            error: answer.results.find((row) => row.error)?.error ?? '',
          }),
          tone: 'danger',
        })
      } else if (answer.failed > 0) {
        toast({
          title: t('cloudflare.pages_settings.msg.batch_delete_partial', {
            succeeded: answer.succeeded,
            failed: answer.failed,
            error: answer.results.find((row) => !row.success)?.error ?? '',
          }),
          tone: 'warning',
        })
      } else {
        toast({
          title: t('cloudflare.pages_settings.msg.batch_delete_success', { count: answer.succeeded }),
          tone: 'success',
        })
      }
      await loadDeployments()
    } catch (reason) {
      toast({
        title: t('cloudflare.pages_settings.msg.batch_delete_failed'),
        description: cfErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  const tabItems: Array<{ id: PagesTab; label: string }> = [
    { id: 'info', label: t('cloudflare.pages_settings.tabs.info') },
    { id: 'domains', label: t('cloudflare.pages_settings.tabs.domains') },
    { id: 'env', label: t('cloudflare.pages_settings.tabs.env_vars') },
    { id: 'bindings', label: t('cloudflare.pages_settings.tabs.bindings') },
    { id: 'deployments', label: t('cloudflare.pages_settings.tabs.deployments') },
  ]

  const bindingTypeOptions: Array<{ value: BindingTypeKey; label: string }> = [
    { value: 'kv_namespaces', label: t('cloudflare.pages_settings.binding_types.kv') },
    { value: 'd1_databases', label: t('cloudflare.pages_settings.binding_types.d1') },
    { value: 'r2_buckets', label: t('cloudflare.pages_settings.binding_types.r2') },
    { value: 'ai', label: 'AI' },
  ]

  return <PagesSettingsDrawerView open={open} onClose={onClose} t={t} name={name} tab={tab} setSelectedDeployments={setSelectedDeployments} Set={Set} pageRows={pageRows} selectedDeployments={selectedDeployments} saving={saving} deleteDeployments={deleteDeployments} loadDeployments={loadDeployments} openBuild={openBuild} tabItems={tabItems} setTab={setTab} error={error} loading={loading} project={project} saveBuildConfig={saveBuildConfig} buildCommand={buildCommand} setBuildCommand={setBuildCommand} buildOutput={buildOutput} setBuildOutput={setBuildOutput} buildRoot={buildRoot} setBuildRoot={setBuildRoot} openDomainModal={openDomainModal} domains={domains} removeDomain={removeDomain} openEnvModal={openEnvModal} envVars={envVars} deleteEnv={deleteEnv} openBindingModal={openBindingModal} bindings={bindings} deleteBinding={deleteBinding} toggleDeployment={toggleDeployment} deploymentAction={deploymentAction} retryDeployment={retryDeployment} rollbackDeployment={rollbackDeployment} openLogs={openLogs} deployments={deployments} deploymentPage={deploymentPage} setDeploymentPage={setDeploymentPage} pageCount={pageCount} domainModal={domainModal} setDomainModal={setDomainModal} addDomain={addDomain} domainZone={domainZone} zoneOptions={zoneOptions} setDomainZone={setDomainZone} domainSub={domainSub} setDomainSub={setDomainSub} envModal={envModal} setEnvModal={setEnvModal} envEditing={envEditing} saveEnv={saveEnv} envForm={envForm} setEnvForm={setEnvForm} bindingModal={bindingModal} setBindingModal={setBindingModal} addBinding={addBinding} bindingType={bindingType} bindingTypeOptions={bindingTypeOptions} setBindingType={setBindingType} loadBindingResources={loadBindingResources} bindingName={bindingName} setBindingName={setBindingName} bindingResource={bindingResource} bindingOptions={bindingOptions} setBindingResource={setBindingResource} r2Disabled={r2Disabled} buildModal={buildModal} setBuildModal={setBuildModal} triggerBuild={triggerBuild} buildBranch={buildBranch} setBuildBranch={setBuildBranch} logDeployment={logDeployment} setLogDeployment={setLogDeployment} logLoading={logLoading} logError={logError} logLines={logLines} />;
}
