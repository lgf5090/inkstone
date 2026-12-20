/**
 * AI Gateway routing: dynamic route list, create/delete actions and the route version/deployment detail.
 */
import { useEffect, useState } from 'react'
import { ExternalLink, Plus, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../../components/feedback'
import { Field, Input } from '../../../../../components/form'
import { Modal, confirm } from '../../../../../components/overlay'
import { Badge, Button } from '../../../../../components/primitives'
import { cfErrorText } from '../../../api/client'
import {
  aiGatewayPlatformApi,
  type PlatformRoute,
  type PlatformRouteDeployment,
  type PlatformRouteVersion,
} from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { useUi } from '../../../../../store/ui'
import { t as uiT } from '../../../../../lib/i18n'
import { AiEmpty, AiError, AiPanel } from '../AiPanel'
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '../../../components/Table'
import { errorCode, permissionText, when } from './shared'

export function RoutingSection({ accountId, gatewayId, cfAccountId }: { accountId: string; gatewayId: string; cfAccountId: string }) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [routes, setRoutes] = useState<PlatformRoute[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openRoute, setOpenRoute] = useState<PlatformRoute | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [routeName, setRouteName] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  const routingError = (reason: unknown): string => (
    errorCode(reason) === 9106
      ? t('cloudflare.ai_platform.routing_auth_missing')
      : permissionText(reason, t('cloudflare.ai_platform.plan_unsupported'))
  )

  async function removeRoute(route: PlatformRoute): Promise<void> {
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.delete_route'),
      description: t('cloudflare.ai_platform.delete_route_hint', { name: route.name || route.id }),
      confirmLabel: t('cloudflare.ai_platform.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    try {
      await aiGatewayPlatformApi.deleteRoute(accountId, gatewayId, route.id)
      toast({ title: t('cloudflare.ai_platform.deleted_toast'), tone: 'success' })
      setRoutes((current) => current.filter((item) => item.id !== route.id))
    } catch (reason) {
      toast({ title: routingError(reason), tone: 'danger' })
    }
  }

  async function createRoute(): Promise<void> {
    if (!routeName.trim()) return
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.routing_create'),
      description: t('cloudflare.ai_platform.routing_create_hint', { name: routeName.trim() }),
      confirmLabel: t('cloudflare.ai_platform.routing_create'),
    })
    if (!accepted) return
    setBusy(true)
    try {
      await aiGatewayPlatformApi.createRoute(accountId, gatewayId, { name: routeName.trim() })
      toast({ title: t('cloudflare.ai_platform.routing_created_toast'), tone: 'success' })
      setCreateOpen(false)
      setRouteName('')
      setReload((value) => value + 1)
    } catch (reason) {
      toast({ title: routingError(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    aiGatewayPlatformApi.routes(accountId, gatewayId)
      .then((body) => { if (!cancelled) { setRoutes(body.items); setError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        setRoutes([])
        setError(routingError(reason))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, reload, t])

  const dashboard = cfAccountId
    ? `https://dash.cloudflare.com/${encodeURIComponent(cfAccountId)}/ai-gateway/gateways/${encodeURIComponent(gatewayId)}`
    : ''

  return (
    <AiPanel
      title={t('cloudflare.ai_platform.section_routing')}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            {t('cloudflare.ai_platform.routing_create')}
          </Button>
          {dashboard ? (
            <a href={dashboard} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[length:var(--text-11-5)] text-[var(--accent)]">
              {t('cloudflare.ai_platform.routing_dashboard')}
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          ) : null}
        </div>
      )}
      bodyClassName="space-y-3"
    >
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.routing_scope_note')}</p>
      {loading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
      {error ? <AiError message={error} /> : null}
      {!loading && !error && routes.length === 0 ? (
        <AiEmpty>
          {t('cloudflare.ai_platform.routing_empty')} {t('cloudflare.ai_platform.routing_empty_hint')}
        </AiEmpty>
      ) : null}
      {routes.length > 0 ? (
        <TableScroll label={t('cloudflare.ai_platform.section_routing')}>
          <Table>
            <THead>
              <Tr>
                <Th>{t('cloudflare.ai_platform.routing_route')}</Th>
                <Th>{t('cloudflare.ai_platform.modified')}</Th>
                <Th>{t('cloudflare.ai_platform.routing_active')}</Th>
                <Th>{t('cloudflare.ai_platform.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {routes.map((route) => (
                <Tr key={route.id}>
                  <Td>
                    <button type="button" className="underline-offset-2 hover:underline" onClick={() => setOpenRoute(route)}>
                      {route.name || route.id}
                    </button>
                  </Td>
                  <Td>{when(route.modified_at)}</Td>
                  <Td>{route.deployment?.version_id ? <Badge tone="success">{route.deployment.version_id.slice(0, 8)}</Badge> : '—'}</Td>
                  <Td>
                    <Button size="sm" variant="secondary" onClick={() => { void removeRoute(route) }}>
                      <Trash2 aria-hidden="true" className="mr-1 size-3.5" />
                      {t('cloudflare.ai_platform.delete')}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      ) : null}
      <Modal
        open={openRoute !== null}
        onClose={() => setOpenRoute(null)}
        title={openRoute?.name ?? ''}
        width={760}
        footer={<Button variant="secondary" onClick={() => setOpenRoute(null)}>{uiT('common.close')}</Button>}
      >
        {openRoute ? <RouteDetail accountId={accountId} gatewayId={gatewayId} route={openRoute} /> : null}
      </Modal>
      <Modal
        open={createOpen}
        onClose={() => { setCreateOpen(false); setRouteName('') }}
        title={t('cloudflare.ai_platform.routing_create')}
        width={520}
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => { setCreateOpen(false); setRouteName('') }}>{t('cloudflare.ai_platform.cancel')}</Button>
            <Button onClick={() => { void createRoute() }} disabled={busy || !routeName.trim()}>
              {busy ? t('cloudflare.ai_platform.saving') : t('cloudflare.ai_platform.routing_create')}
            </Button>
          </div>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.ai_platform.routing_name')}>
            <Input value={routeName} onChange={(event) => setRouteName(event.target.value)} placeholder="my-route" />
          </Field>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('cloudflare.ai_platform.routing_create_note')}
          </p>
        </div>
      </Modal>
    </AiPanel>
  )
}

function RouteDetail({ accountId, gatewayId, route }: { accountId: string; gatewayId: string; route: PlatformRoute }) {
  const t = useCfT()
  const [versions, setVersions] = useState<PlatformRouteVersion[]>([])
  const [deployments, setDeployments] = useState<PlatformRouteDeployment[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      aiGatewayPlatformApi.routeVersions(accountId, gatewayId, route.id),
      aiGatewayPlatformApi.routeDeployments(accountId, gatewayId, route.id),
    ])
      .then(([versionBody, deploymentBody]) => {
        if (cancelled) return
        setVersions(versionBody.items)
        setDeployments(deploymentBody.items)
        setError(null)
      })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, route.id])

  return (
    <div className="space-y-3">
      {error ? <AiError message={error} /> : null}
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.routing_version_delete_note')}</p>
      <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('cloudflare.ai_platform.routing_versions')}</h3>
      {versions.length === 0 ? <AiEmpty>{t('cloudflare.ai_platform.routing_empty')}</AiEmpty> : (
        <TableScroll label={t('cloudflare.ai_platform.routing_versions')}>
          <Table>
            <THead><Tr><Th>{t('cloudflare.ai_platform.id')}</Th><Th>{t('cloudflare.ai_platform.routing_active')}</Th><Th>{t('cloudflare.ai_platform.routing_created')}</Th></Tr></THead>
            <TBody>
              {versions.map((version) => (
                <Tr key={version.version_id}>
                  <Td className="font-mono">{version.version_id}</Td>
                  <Td>{version.active === 'true' ? <Badge tone="success">{t('cloudflare.ai_platform.routing_active')}</Badge> : '—'}</Td>
                  <Td>{when(version.created_at)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}
      <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('cloudflare.ai_platform.routing_deployments')}</h3>
      {deployments.length === 0 ? <AiEmpty>{t('cloudflare.ai_platform.routing_empty')}</AiEmpty> : (
        <TableScroll label={t('cloudflare.ai_platform.routing_deployments')}>
          <Table>
            <THead><Tr><Th>{t('cloudflare.ai_platform.id')}</Th><Th>{t('cloudflare.ai_platform.routing_version')}</Th><Th>{t('cloudflare.ai_platform.routing_created')}</Th></Tr></THead>
            <TBody>
              {deployments.map((deployment) => (
                <Tr key={deployment.deployment_id}>
                  <Td className="font-mono">{deployment.deployment_id}</Td>
                  <Td className="font-mono">{deployment.version_id}</Td>
                  <Td>{when(deployment.created_at)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}
    </div>
  )
}
