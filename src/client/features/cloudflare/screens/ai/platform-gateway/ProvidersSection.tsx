/**
 * AI Gateway providers: configured BYOK provider keys and their create/rotate/delete modals.
 */
import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { LoadingBlock } from '../../../../../components/feedback'
import { Field, Input } from '../../../../../components/form'
import { Modal, confirm } from '../../../../../components/overlay'
import { Badge, Button } from '../../../../../components/primitives'
import {
  aiGatewayPlatformApi,
  type PlatformPage,
  type PlatformProviderConfig,
} from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { useUi } from '../../../../../store/ui'
import { AiEmpty, AiError, AiPanel } from '../AiPanel'
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '../../../components/Table'
import { errorCode, permissionText, when } from './shared'

export function ProvidersSection({ accountId, gatewayId }: { accountId: string; gatewayId: string }) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [result, setResult] = useState<PlatformPage<PlatformProviderConfig> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [alias, setAlias] = useState('')
  const [slug, setSlug] = useState('openai')
  const [secret, setSecret] = useState('')
  const [rotateTarget, setRotateTarget] = useState<PlatformProviderConfig | null>(null)
  const [rotateSecret, setRotateSecret] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    aiGatewayPlatformApi.providerConfigs(accountId, gatewayId)
      .then((body) => { if (!cancelled) { setResult(body); setError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        setResult(null)
        setError(permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, reload, t])

  async function createProvider(): Promise<void> {
    if (busy || !alias.trim() || !slug.trim() || !secret.trim()) return
    setBusy(true)
    try {
      await aiGatewayPlatformApi.createProviderConfig(accountId, gatewayId, {
        alias: alias.trim(),
        provider_slug: slug.trim(),
        secret: secret.trim(),
      })
      toast({ title: t('cloudflare.ai_platform.provider_created'), tone: 'success' })
      setCreateOpen(false)
      setAlias('')
      setSecret('')
      setReload((value) => value + 1)
    } catch (reason) {
      toast({ title: permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function deleteProvider(provider: PlatformProviderConfig): Promise<void> {
    const accepted = await confirm({
      title: t('cloudflare.ai_platform.provider_delete'),
      description: t('cloudflare.ai_platform.provider_delete_hint', { alias: provider.alias }),
      confirmLabel: t('cloudflare.ai_platform.delete'),
      tone: 'danger',
    })
    if (!accepted) return
    setBusy(true)
    try {
      await aiGatewayPlatformApi.deleteProviderConfig(accountId, gatewayId, provider.id)
      toast({ title: t('cloudflare.ai_platform.deleted_toast'), tone: 'success' })
      setReload((value) => value + 1)
    } catch (reason) {
      toast({ title: permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function rotateProvider(): Promise<void> {
    if (!rotateTarget || !rotateSecret.trim()) return
    setBusy(true)
    try {
      await aiGatewayPlatformApi.updateProviderConfig(accountId, gatewayId, rotateTarget.id, {
        secret: rotateSecret.trim(),
      })
      toast({ title: t('cloudflare.ai_platform.provider_updated'), tone: 'success' })
      setRotateTarget(null)
      setRotateSecret('')
      setReload((value) => value + 1)
    } catch (reason) {
      const pending = errorCode(reason) === 7020
        || (reason as { code?: string } | null)?.code === 'cloudflare_secret_pending'
      toast({
        title: pending
          ? t('cloudflare.ai_platform.provider_secret_pending')
          : permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')),
        tone: pending ? 'warning' : 'danger',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
    <AiPanel
      title={t('cloudflare.ai_platform.section_providers')}
      actions={(
        <Button size="sm" variant="secondary" onClick={() => setCreateOpen(true)}>
          <Plus aria-hidden="true" className="mr-1 size-3.5" />
          {t('cloudflare.ai_platform.provider_create')}
        </Button>
      )}
      bodyClassName="space-y-3"
    >
      {loading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
      {error ? <AiError message={error} /> : null}
      {!loading && !error && result && result.items.length === 0 ? (
        <AiEmpty>
          {t('cloudflare.ai_platform.providers_empty')} {t('cloudflare.ai_platform.providers_empty_hint')}
        </AiEmpty>
      ) : null}
      {result && result.items.length > 0 ? (
        <TableScroll label={t('cloudflare.ai_platform.section_providers')}>
          <Table>
            <THead>
              <Tr>
                <Th>{t('cloudflare.ai_platform.providers_alias')}</Th>
                <Th>{t('cloudflare.ai_platform.providers_slug')}</Th>
                <Th>{t('cloudflare.ai_platform.providers_secret')}</Th>
                <Th>{t('cloudflare.ai_platform.providers_default')}</Th>
                <Th>{t('cloudflare.ai_platform.modified')}</Th>
                <Th>{t('cloudflare.ai_platform.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {result.items.map((provider) => (
                <Tr key={provider.id}>
                  <Td>{provider.alias}</Td>
                  <Td>{provider.provider_slug}</Td>
                  <Td className="font-mono">{provider.secret_preview}</Td>
                  <Td>{provider.default_config ? <Badge tone="accent">{t('cloudflare.ai_platform.providers_default')}</Badge> : '—'}</Td>
                  <Td>{when(provider.modified_at)}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setRotateTarget(provider); setRotateSecret('') }}>
                        {t('cloudflare.ai_platform.provider_rotate')}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void deleteProvider(provider) }}>
                        <Trash2 aria-hidden="true" className="mr-1 size-3.5" />
                        {t('cloudflare.ai_platform.delete')}
                      </Button>
                    </div>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      ) : null}
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.providers_update_note')}</p>
    </AiPanel>
    <Modal
      open={createOpen}
      onClose={() => setCreateOpen(false)}
      title={t('cloudflare.ai_platform.provider_create')}
      width={520}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setCreateOpen(false)}>{t('cloudflare.ai_platform.cancel')}</Button>
          <Button onClick={() => { void createProvider() }} disabled={busy || !alias.trim() || !secret.trim()}>
            {busy ? t('cloudflare.ai_platform.saving') : t('cloudflare.ai_platform.save')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <Field label={t('cloudflare.ai_platform.providers_alias')}>
          <Input value={alias} onChange={(event) => setAlias(event.target.value)} placeholder="openai-main" />
        </Field>
        <Field label={t('cloudflare.ai_platform.providers_slug')}>
          <Input value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="openai" />
        </Field>
        <Field label={t('cloudflare.ai_platform.providers_secret')} hint={t('cloudflare.ai_platform.providers_secret_hint')}>
          <Input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} />
        </Field>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('cloudflare.ai_platform.providers_secret_name_hint')}
        </p>
      </div>
    </Modal>
    <Modal
      open={rotateTarget !== null}
      onClose={() => { setRotateTarget(null); setRotateSecret('') }}
      title={t('cloudflare.ai_platform.provider_rotate')}
      width={520}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => { setRotateTarget(null); setRotateSecret('') }}>{t('cloudflare.ai_platform.cancel')}</Button>
          <Button onClick={() => { void rotateProvider() }} disabled={busy || !rotateSecret.trim()}>
            {busy ? t('cloudflare.ai_platform.saving') : t('cloudflare.ai_platform.save')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {rotateTarget ? `${rotateTarget.alias} · ${rotateTarget.provider_slug}` : ''}
        </p>
        <Field label={t('cloudflare.ai_platform.providers_secret')} hint={t('cloudflare.ai_platform.providers_secret_hint')}>
          <Input type="password" value={rotateSecret} onChange={(event) => setRotateSecret(event.target.value)} />
        </Field>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('cloudflare.ai_platform.provider_rotate_hint')}
        </p>
      </div>
    </Modal>
    </>
  )
}
