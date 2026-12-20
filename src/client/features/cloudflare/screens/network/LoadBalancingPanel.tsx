/**
 * Load balancing: pools, monitors and zone load balancers, including the PATCH edits the API allows.
 */
import { useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox, Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  networkApi,
  type LoadBalancerMonitor,
  type LoadBalancerPool,
  type PoolHealth,
  type ZoneLoadBalancer,
} from '../../api/network'
import { useCfT, type CloudflareMessageKey } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'
import { BadgeForEnabled } from './shared'

export function LoadBalancingPanel({ accountId, zoneId, readOnly }: { accountId: string; zoneId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [pools, setPools] = useState<LoadBalancerPool[]>([])
  const [monitors, setMonitors] = useState<LoadBalancerMonitor[]>([])
  const [loadBalancers, setLoadBalancers] = useState<ZoneLoadBalancer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [health, setHealth] = useState<PoolHealth | null>(null)
  const [busy, setBusy] = useState(false)
  const [poolOpen, setPoolOpen] = useState(false)
  const [poolName, setPoolName] = useState('')
  const [poolAddress, setPoolAddress] = useState('')
  const [poolMonitor, setPoolMonitor] = useState('')
  const [monitorOpen, setMonitorOpen] = useState(false)
  const [monitorDescription, setMonitorDescription] = useState('')
  const [monitorType, setMonitorType] = useState<'http' | 'https'>('http')
  const [monitorMethod, setMonitorMethod] = useState<'GET' | 'HEAD'>('GET')
  const [monitorPath, setMonitorPath] = useState('/')
  const [monitorCodes, setMonitorCodes] = useState('200')
  const [monitorInterval, setMonitorInterval] = useState('60')
  const [monitorTimeout, setMonitorTimeout] = useState('5')
  const [monitorRetries, setMonitorRetries] = useState('2')
  const [lbOpen, setLbOpen] = useState(false)
  const [lbName, setLbName] = useState('')
  const [lbPool, setLbPool] = useState('')
  const [lbEdit, setLbEdit] = useState<ZoneLoadBalancer | null>(null)
  const [lbEditName, setLbEditName] = useState('')
  const [lbEditEnabled, setLbEditEnabled] = useState(true)
  const [lbEditProxied, setLbEditProxied] = useState(true)
  const [lbEditFallback, setLbEditFallback] = useState('')
  const [lbEditPools, setLbEditPools] = useState<string[]>([])
  const [lbEditSteering, setLbEditSteering] = useState('off')
  const [lbEditDescription, setLbEditDescription] = useState('')

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void Promise.all([
      networkApi.pools(accountId),
      networkApi.monitors(accountId),
      zoneId ? networkApi.zoneLoadBalancers(accountId, zoneId) : Promise.resolve({ loadBalancers: [] }),
    ])
      .then(([poolBody, monitorBody, lbBody]) => {
        if (cancelled) return
        setPools(poolBody.pools)
        setMonitors(monitorBody.monitors)
        setLoadBalancers(lbBody.loadBalancers)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(cfErrorText(reason))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [accountId, zoneId, nonce])

  async function openHealth(pool: LoadBalancerPool): Promise<void> {
    try {
      setHealth(await networkApi.poolHealth(accountId, pool.id))
    } catch (reason) {
      setHealth({ poolId: pool.id, healthy: false, origins: [] })
      console.warn('[inkstone] Pool health failed:', cfErrorText(reason))
    }
  }

  async function createPool(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.createPool(accountId, {
        name: poolName.trim(),
        address: poolAddress.trim(),
        ...(poolMonitor ? { monitorId: poolMonitor } : {}),
      })
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setPoolOpen(false)
      setPoolName('')
      setPoolAddress('')
      setPoolMonitor('')
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function createMonitor(): Promise<void> {
    setBusy(true)
    try {
      await networkApi.createMonitor(accountId, {
        description: monitorDescription.trim(),
        type: monitorType,
        method: monitorMethod,
        path: monitorPath.trim(),
        expectedCodes: monitorCodes.trim(),
        interval: Number(monitorInterval),
        timeout: Number(monitorTimeout),
        retries: Number(monitorRetries),
      })
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setMonitorOpen(false)
      setMonitorDescription('')
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function createLoadBalancer(): Promise<void> {
    if (!zoneId || !lbPool) return
    setBusy(true)
    try {
      await networkApi.createZoneLoadBalancer(accountId, zoneId, {
        name: lbName.trim(),
        fallbackPool: lbPool,
        defaultPools: [lbPool],
      })
      toast({ title: tcf('cloudflare.network.created'), tone: 'success' })
      setLbOpen(false)
      setLbName('')
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  function openLbEdit(loadBalancer: ZoneLoadBalancer): void {
    setLbEdit(loadBalancer)
    setLbEditName(loadBalancer.name)
    setLbEditEnabled(loadBalancer.enabled)
    setLbEditProxied(loadBalancer.proxied)
    setLbEditFallback(loadBalancer.fallbackPool)
    setLbEditPools(loadBalancer.defaultPools)
    setLbEditSteering(loadBalancer.steeringPolicy || 'off')
    setLbEditDescription(loadBalancer.description)
  }

  async function saveLbEdit(): Promise<void> {
    if (!zoneId || !lbEdit || lbEditPools.length === 0) return
    setBusy(true)
    try {
      await networkApi.updateZoneLoadBalancer(accountId, zoneId, lbEdit.id, {
        name: lbEditName.trim(),
        enabled: lbEditEnabled,
        proxied: lbEditProxied,
        ...(lbEditFallback ? { fallbackPool: lbEditFallback } : {}),
        defaultPools: lbEditPools,
        steeringPolicy: lbEditSteering,
        description: lbEditDescription.trim(),
      })
      toast({ title: tcf('cloudflare.network.updated'), tone: 'success' })
      setLbEdit(null)
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removePool(pool: LoadBalancerPool): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: pool.name || pool.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deletePool(accountId, pool.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeMonitor(monitor: LoadBalancerMonitor): Promise<void> {
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: monitor.description || monitor.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteMonitor(accountId, monitor.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function removeLoadBalancer(loadBalancer: ZoneLoadBalancer): Promise<void> {
    if (!zoneId) return
    const ok = await confirm({
      title: uiT('common.delete'),
      description: tcf('cloudflare.network.delete_confirm', { name: loadBalancer.name || loadBalancer.id }),
      confirmLabel: uiT('common.delete'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await networkApi.deleteZoneLoadBalancer(accountId, zoneId, loadBalancer.id)
      toast({ title: tcf('cloudflare.network.deleted'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />

  return (
    <div className="space-y-4">
      <Panel
        title={tcf('cloudflare.network.lb.pools')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly}
            onClick={() => setPoolOpen(true)}
          >
            {tcf('cloudflare.network.lb.add_pool')}
          </Button>
        )}
      >
        {pools.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.lb.no_pools')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.lb.pools')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.lb.name')}</Th>
                <Th>{tcf('cloudflare.network.lb.origins')}</Th>
                <Th>{tcf('cloudflare.network.lb.monitor')}</Th>
                <Th>{tcf('cloudflare.network.lb.notification_email')}</Th>
                <Th>{tcf('cloudflare.network.status')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {pools.map((pool) => (
                  <Tr key={pool.id}>
                    <Td className="font-medium">{pool.name || pool.id}</Td>
                    <Td className="tabular">{pool.originCount}</Td>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{pool.monitorId || '—'}</Td>
                    <Td className="max-w-48 truncate text-[var(--text-tertiary)]">{pool.notificationEmail || '—'}</Td>
                    <Td><BadgeForEnabled enabled={pool.enabled} /></Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="ghost" onClick={() => void openHealth(pool)}>{tcf('cloudflare.network.lb.health')}</Button>
                        <IconButton
                          label={uiT('common.delete')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => { void removePool(pool) }}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Panel
        title={tcf('cloudflare.network.lb.monitors')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly}
            onClick={() => setMonitorOpen(true)}
          >
            {tcf('cloudflare.network.lb.add_monitor')}
          </Button>
        )}
      >
        {monitors.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.lb.no_monitors')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.lb.monitors')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.lb.description')}</Th>
                <Th>{tcf('cloudflare.network.lb.type')}</Th>
                <Th>{tcf('cloudflare.network.lb.method_path')}</Th>
                <Th>{tcf('cloudflare.network.lb.expected_codes')}</Th>
                <Th>{tcf('cloudflare.network.lb.interval_timeout')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {monitors.map((monitor) => (
                  <Tr key={monitor.id}>
                    <Td>{monitor.description || monitor.id}</Td>
                    <Td>{monitor.type || '—'}</Td>
                    <Td className="font-mono text-[length:var(--text-11-5)]">
                      {[monitor.method, monitor.path].filter(Boolean).join(' ') || '—'}
                    </Td>
                    <Td>{monitor.expectedCodes || '—'}</Td>
                    <Td className="tabular text-[var(--text-tertiary)]">
                      {[monitor.interval, monitor.timeout, monitor.retries].map((value) => value ?? '—').join(' / ')}
                    </Td>
                    <Td>
                      <IconButton
                        label={uiT('common.delete')}
                        size="xs"
                        disabled={readOnly || busy}
                        onClick={() => { void removeMonitor(monitor) }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Panel
        title={tcf('cloudflare.network.lb.zone_load_balancers')}
        bodyClassName="p-0"
        actions={(
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={readOnly || !zoneId}
            onClick={() => setLbOpen(true)}
          >
            {tcf('cloudflare.network.lb.add_load_balancer')}
          </Button>
        )}
      >
        {loadBalancers.length === 0 ? <PanelEmpty>{tcf('cloudflare.network.lb.no_load_balancers')}</PanelEmpty> : (
          <TableScroll label={tcf('cloudflare.network.lb.zone_load_balancers')}>
            <Table>
              <THead><Tr>
                <Th>{tcf('cloudflare.network.lb.name')}</Th>
                <Th>{tcf('cloudflare.network.lb.default_pools')}</Th>
                <Th>{tcf('cloudflare.network.lb.fallback_pool')}</Th>
                <Th>{tcf('cloudflare.network.lb.steering')}</Th>
                <Th>{tcf('cloudflare.network.status')}</Th>
                <Th>{tcf('cloudflare.network.actions')}</Th>
              </Tr></THead>
              <TBody>
                {loadBalancers.map((lb) => (
                  <Tr key={lb.id}>
                    <Td className="font-medium">{lb.name || lb.id}</Td>
                    <Td className="max-w-56 truncate text-[var(--text-secondary)]">{lb.defaultPools.join(', ') || '—'}</Td>
                    <Td className="font-mono text-[length:var(--text-11-5)]">{lb.fallbackPool || '—'}</Td>
                    <Td>{lb.steeringPolicy || '—'}</Td>
                    <Td><BadgeForEnabled enabled={lb.enabled} /></Td>
                    <Td>
                      <div className="flex items-center gap-1">
                        <IconButton
                          label={tcf('cloudflare.network.lb.edit_load_balancer')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => openLbEdit(lb)}
                        >
                          <Pencil size={13} />
                        </IconButton>
                        <IconButton
                          label={uiT('common.delete')}
                          size="xs"
                          disabled={readOnly || busy}
                          onClick={() => { void removeLoadBalancer(lb) }}
                        >
                          <Trash2 size={13} />
                        </IconButton>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Modal open={health !== null} onClose={() => setHealth(null)} title={tcf('cloudflare.network.lb.health')} width={520}>
        {health ? (
          <div className="space-y-2">
            <Badge tone={health.healthy ? 'success' : 'danger'}>
              {health.healthy ? tcf('cloudflare.network.lb.healthy') : tcf('cloudflare.network.lb.unhealthy')}
            </Badge>
            {health.origins.length === 0 ? <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{tcf('cloudflare.network.lb.no_origins')}</p> : (
              <ul className="space-y-1">
                {health.origins.map((origin) => (
                  <li key={origin.address} className="flex items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-12)]">
                    <span className="font-mono">{origin.address}</span>
                    <Badge tone={origin.disabled ? 'neutral' : origin.healthy ? 'success' : 'danger'}>
                      {origin.disabled
                        ? tcf('cloudflare.network.lb.disabled')
                        : origin.healthy ? tcf('cloudflare.network.lb.healthy') : tcf('cloudflare.network.lb.unhealthy')}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={poolOpen}
        onClose={() => setPoolOpen(false)}
        title={tcf('cloudflare.network.lb.add_pool')}
        width={520}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setPoolOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!poolName.trim() || !poolAddress.trim()}
              onClick={() => { void createPool() }}
            >
              {tcf('cloudflare.network.lb.add_pool')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.lb.pool_name')}>
            <Input
              value={poolName}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setPoolName(event.target.value)}
            />
          </Field>
          <Field label={tcf('cloudflare.network.lb.origin_address')}>
            <Input
              value={poolAddress}
              placeholder="192.0.2.1"
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setPoolAddress(event.target.value)}
            />
          </Field>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.lb.monitor_optional')}
            </p>
            <SelectMenu
              label={tcf('cloudflare.network.lb.monitor_optional')}
              value={poolMonitor}
              options={monitors.map((monitor) => ({ value: monitor.id, label: monitor.description || monitor.id }))}
              placeholder={tcf('cloudflare.network.lb.monitor_optional')}
              onChange={setPoolMonitor}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={monitorOpen}
        onClose={() => setMonitorOpen(false)}
        title={tcf('cloudflare.network.lb.add_monitor')}
        width={560}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setMonitorOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!monitorDescription.trim() || !monitorPath.trim()}
              onClick={() => { void createMonitor() }}
            >
              {tcf('cloudflare.network.lb.add_monitor')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.lb.monitor_description')}>
            <Input value={monitorDescription} onChange={(event) => setMonitorDescription(event.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <div className="w-28">
              <SelectMenu
                label={tcf('cloudflare.network.lb.type')}
                value={monitorType}
                options={[{ value: 'http', label: 'HTTP' }, { value: 'https', label: 'HTTPS' }]}
                onChange={setMonitorType}
              />
            </div>
            <div className="w-28">
              <SelectMenu
                label={tcf('cloudflare.network.lb.method_path')}
                value={monitorMethod}
                options={[{ value: 'GET', label: 'GET' }, { value: 'HEAD', label: 'HEAD' }]}
                onChange={setMonitorMethod}
              />
            </div>
            <Field label={tcf('cloudflare.network.lb.method_path')} className="min-w-40 flex-1">
              <Input value={monitorPath} onChange={(event) => setMonitorPath(event.target.value)} />
            </Field>
          </div>
          <Field label={tcf('cloudflare.network.lb.expected_codes')}>
            <Input value={monitorCodes} onChange={(event) => setMonitorCodes(event.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Field label={tcf('cloudflare.network.lb.monitor_interval')} className="w-32">
              <Input type="number" min={1} max={3600} value={monitorInterval} onChange={(event) => setMonitorInterval(event.target.value)} />
            </Field>
            <Field label={tcf('cloudflare.network.lb.monitor_timeout')} className="w-32">
              <Input type="number" min={1} max={30} value={monitorTimeout} onChange={(event) => setMonitorTimeout(event.target.value)} />
            </Field>
            <Field label={tcf('cloudflare.network.lb.monitor_retries')} className="w-32">
              <Input type="number" min={0} max={10} value={monitorRetries} onChange={(event) => setMonitorRetries(event.target.value)} />
            </Field>
          </div>
        </div>
      </Modal>

      <Modal
        open={lbOpen}
        onClose={() => setLbOpen(false)}
        title={tcf('cloudflare.network.lb.add_load_balancer')}
        width={520}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setLbOpen(false)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!lbName.trim() || !lbPool}
              onClick={() => { void createLoadBalancer() }}
            >
              {tcf('cloudflare.network.lb.add_load_balancer')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.lb.load_balancer_name')}>
            <Input
              value={lbName}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setLbName(event.target.value)}
            />
          </Field>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.lb.pool')}
            </p>
            {pools.length === 0 ? (
              <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {tcf('cloudflare.network.lb.no_pools')}
              </p>
            ) : (
              <SelectMenu
                label={tcf('cloudflare.network.lb.pool')}
                value={lbPool}
                options={pools.map((pool) => ({ value: pool.id, label: pool.name || pool.id }))}
                placeholder={tcf('cloudflare.network.lb.pool')}
                onChange={setLbPool}
              />
            )}
          </div>
        </div>
      </Modal>
      <Modal
        open={lbEdit !== null}
        onClose={() => setLbEdit(null)}
        title={tcf('cloudflare.network.lb.edit_load_balancer')}
        width={560}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setLbEdit(null)}>{uiT('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!lbEditName.trim() || lbEditPools.length === 0}
              onClick={() => { void saveLbEdit() }}
            >
              {uiT('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label={tcf('cloudflare.network.lb.load_balancer_name')}>
            <Input
              value={lbEditName}
              className="font-mono text-[length:var(--text-11-5)]"
              onChange={(event) => setLbEditName(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-4">
            <Checkbox checked={lbEditEnabled} label={tcf('cloudflare.network.lb.enabled')} onChange={setLbEditEnabled} />
            <Checkbox checked={lbEditProxied} label={tcf('cloudflare.network.lb.proxied')} onChange={setLbEditProxied} />
          </div>
          <div>
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.lb.default_pools')}
            </p>
            <div className="space-y-1.5">
              {pools.map((pool) => (
                <Checkbox
                  key={pool.id}
                  checked={lbEditPools.includes(pool.id)}
                  label={pool.name || pool.id}
                  onChange={(checked) => setLbEditPools((current) => (
                    checked ? [...current, pool.id] : current.filter((id) => id !== pool.id)
                  ))}
                />
              ))}
            </div>
          </div>
          <div className="w-56">
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.lb.fallback_pool')}
            </p>
            <SelectMenu
              label={tcf('cloudflare.network.lb.fallback_pool')}
              value={lbEditFallback}
              options={pools.map((pool) => ({ value: pool.id, label: pool.name || pool.id }))}
              onChange={setLbEditFallback}
            />
          </div>
          <div className="w-64">
            <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {tcf('cloudflare.network.lb.steering_policy')}
            </p>
            <SelectMenu
              label={tcf('cloudflare.network.lb.steering_policy')}
              value={lbEditSteering}
              options={[
                'off',
                'geo',
                'random',
                'dynamic_latency',
                'proximity',
                'least_outstanding_requests',
                'least_connections',
              ].map((value) => ({
                value,
                label: tcf(`cloudflare.network.lb.steering.${value}` as CloudflareMessageKey),
              }))}
              onChange={setLbEditSteering}
            />
          </div>
          <Field label={tcf('cloudflare.network.lb.description')}>
            <Input value={lbEditDescription} maxLength={256} onChange={(event) => setLbEditDescription(event.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  )
}
