/**
 * Zone managed headers and bot-management settings.
 *
 * Managed headers are saved as the full enabled map so the PATCH cannot half-apply. Bot management
 * writes only the three switches the form owns. Both actions are refused for demo accounts upstream.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { Checkbox } from '../../../../components/form'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  securityToolsApi,
  type BotManagementSettings,
  type ManagedHeader,
  type ManagedHeaders,
} from '../../api/security-tools'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

export function ManagedSecurityPanel({
  accountId,
  zoneId,
  readOnly,
}: {
  accountId: string
  zoneId: string
  readOnly: boolean
}) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [headers, setHeaders] = useState<ManagedHeaders | null>(null)
  const [bot, setBot] = useState<BotManagementSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    void Promise.all([
      securityToolsApi.managedHeaders(accountId, zoneId),
      securityToolsApi.botManagement(accountId, zoneId),
    ])
      .then(([headerBody, botBody]) => {
        if (cancelled) return
        setHeaders(headerBody)
        setBot(botBody)
      })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, zoneId, nonce])

  function toggleHeader(kind: 'request' | 'response', id: string, enabled: boolean): void {
    setHeaders((current) => {
      if (!current) return current
      return {
        ...current,
        [kind]: current[kind].map((header) => header.id === id ? { ...header, enabled } : header),
      }
    })
  }

  async function saveHeaders(): Promise<void> {
    if (!headers) return
    setBusy(true)
    try {
      const next = await securityToolsApi.updateManagedHeaders(accountId, zoneId, {
        request: headers.request.map(({ id, enabled }) => ({ id, enabled })),
        response: headers.response.map(({ id, enabled }) => ({ id, enabled })),
      })
      setHeaders(next)
      toast({ title: tcf('cloudflare.dns.managed.saved'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function saveBot(): Promise<void> {
    if (!bot) return
    setBusy(true)
    try {
      const next = await securityToolsApi.updateBotManagement(accountId, zoneId, {
        fightMode: bot.fightMode,
        enableJs: bot.enableJs,
        crawlerProtection: bot.crawlerProtection === 'enabled' ? 'enabled' : 'disabled',
      })
      setBot(next)
      toast({ title: tcf('cloudflare.dns.managed.saved'), tone: 'success' })
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (loading) return <LoadingBlock />
  if (error) return <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />

  return (
    <div className="space-y-4">
      <Panel
        title={tcf('cloudflare.dns.managed.headers_title')}
        actions={(
          <Button size="sm" loading={busy} disabled={readOnly} onClick={() => void saveHeaders()}>
            {uiT('common.save')}
          </Button>
        )}
      >
        {!headers || (headers.request.length === 0 && headers.response.length === 0) ? (
          <PanelEmpty>{tcf('cloudflare.dns.managed.no_headers')}</PanelEmpty>
        ) : (
          <div className="space-y-4">
            <HeaderTable
              title={tcf('cloudflare.dns.managed.request_headers')}
              statusLabel={tcf('cloudflare.dns.managed.status')}
              rows={headers.request}
              readOnly={readOnly}
              onToggle={(id, enabled) => toggleHeader('request', id, enabled)}
            />
            <HeaderTable
              title={tcf('cloudflare.dns.managed.response_headers')}
              statusLabel={tcf('cloudflare.dns.managed.status')}
              rows={headers.response}
              readOnly={readOnly}
              onToggle={(id, enabled) => toggleHeader('response', id, enabled)}
            />
          </div>
        )}
      </Panel>

      <Panel
        title={tcf('cloudflare.dns.managed.bot_title')}
        actions={(
          <Button size="sm" loading={busy} disabled={readOnly} onClick={() => void saveBot()}>
            {uiT('common.save')}
          </Button>
        )}
      >
        {bot ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-4">
              <Checkbox
                checked={bot.fightMode}
                disabled={readOnly}
                label={tcf('cloudflare.dns.managed.fight_mode')}
                onChange={(next) => setBot({ ...bot, fightMode: next })}
              />
              <Checkbox
                checked={bot.enableJs}
                disabled={readOnly}
                label={tcf('cloudflare.dns.managed.enable_js')}
                onChange={(next) => setBot({ ...bot, enableJs: next })}
              />
            </div>
            <div className="w-56">
              <p className="mb-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
                {tcf('cloudflare.dns.managed.crawler_protection')}
              </p>
              <SelectMenu
                label={tcf('cloudflare.dns.managed.crawler_protection')}
                value={bot.crawlerProtection === 'enabled' ? 'enabled' : 'disabled'}
                options={[
                  { value: 'disabled', label: tcf('cloudflare.dns.managed.disabled') },
                  { value: 'enabled', label: tcf('cloudflare.dns.managed.enabled') },
                ]}
                onChange={(value) => setBot({ ...bot, crawlerProtection: value })}
              />
            </div>
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {tcf('cloudflare.dns.managed.bot_hint')}
              {bot.usingLatestModel ? ` ${tcf('cloudflare.dns.managed.latest_model')}` : ''}
            </p>
          </div>
        ) : <PanelEmpty>{tcf('cloudflare.dns.managed.no_bot')}</PanelEmpty>}
      </Panel>
    </div>
  )
}

function HeaderTable({
  title,
  statusLabel,
  rows,
  readOnly,
  onToggle,
}: {
  title: string
  statusLabel: string
  rows: ManagedHeader[]
  readOnly: boolean
  onToggle: (id: string, enabled: boolean) => void
}) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-1.5">
      <h3 className="text-[length:var(--text-11)] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">{title}</h3>
      <TableScroll label={title}>
        <Table>
          <THead><Tr><Th>{title}</Th><Th>{statusLabel}</Th></Tr></THead>
          <TBody>
            {rows.map((header) => (
              <Tr key={header.id}>
                <Td className="font-mono text-[length:var(--text-11-5)]">{header.id}</Td>
                <Td>
                  <div className="flex flex-wrap items-center gap-2">
                    <Checkbox
                      checked={header.enabled}
                      disabled={readOnly}
                      label={<span className="sr-only">{header.id}</span>}
                      onChange={(next) => onToggle(header.id, next)}
                    />
                    {header.hasConflict ? <Badge tone="warning">{header.conflictsWith.join(', ') || '—'}</Badge> : null}
                  </div>
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </TableScroll>
    </section>
  )
}
