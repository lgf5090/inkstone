/**
 * AI Gateway logs: the paged, filterable request log and the detail drawer for one request.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../../components/feedback'
import { Field, Input } from '../../../../../components/form'
import { Modal } from '../../../../../components/overlay'
import { Badge, Button } from '../../../../../components/primitives'
import { DatePicker } from '../../../../../components/date-picker'
import { SelectMenu } from '../../../../../components/select-menu'
import { cfErrorText } from '../../../api/client'
import {
  aiGatewayPlatformApi,
  type PlatformLog,
  type PlatformLogDetail,
  type PlatformPage,
} from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { t as uiT } from '../../../../../lib/i18n'
import { AiEmpty, AiError, AiPanel } from '../AiPanel'
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '../../../components/Table'
import { GatewayField, Pager, isoDay, number, permissionText, when } from './shared'

export function LogsSection({ accountId, gatewayId }: { accountId: string; gatewayId: string }) {
  const t = useCfT()
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [applied, setApplied] = useState(0)
  const [result, setResult] = useState<PlatformPage<PlatformLog> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<PlatformLogDetail | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    aiGatewayPlatformApi.logs(accountId, gatewayId, {
      page,
      perPage: 20,
      status,
      provider,
      model,
      from: isoDay(from),
      to: isoDay(to, true),
    })
      .then((body) => { if (!cancelled) { setResult(body); setError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        setResult(null)
        setError(permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, page, applied, status, provider, model, from, to, t])

  const statusOptions = [
    { value: '', label: t('cloudflare.ai_platform.logs_all') },
    { value: 'success', label: t('cloudflare.ai_platform.logs_success') },
    { value: 'error', label: t('cloudflare.ai_platform.logs_error') },
  ]

  return (
    <AiPanel title={t('cloudflare.ai_platform.section_logs')} bodyClassName="space-y-3">
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
        {t('cloudflare.ai_platform.logs_scope_note')}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('cloudflare.ai_platform.logs_status')} className="w-36">
          <SelectMenu label={t('cloudflare.ai_platform.logs_status')} value={status} options={statusOptions} onChange={(value) => { setStatus(value); setPage(1); setApplied((n) => n + 1) }} width={180} />
        </Field>
        <Field label={t('cloudflare.ai_platform.logs_provider')} className="w-44">
          <Input value={provider} onChange={(event) => setProvider(event.target.value)} placeholder="workers-ai" />
        </Field>
        <Field label={t('cloudflare.ai_platform.logs_model')} className="w-52">
          <Input value={model} onChange={(event) => setModel(event.target.value)} placeholder={t('cloudflare.ai_platform.logs_model_placeholder')} />
        </Field>
        <Field label={t('cloudflare.ai_platform.logs_from')} className="w-40">
          <DatePicker label={t('cloudflare.ai_platform.logs_from')} value={from} onChange={(value) => { setFrom(value); setPage(1); setApplied((n) => n + 1) }} />
        </Field>
        <Field label={t('cloudflare.ai_platform.logs_to')} className="w-40">
          <DatePicker label={t('cloudflare.ai_platform.logs_to')} value={to} onChange={(value) => { setTo(value); setPage(1); setApplied((n) => n + 1) }} />
        </Field>
        <Button size="sm" onClick={() => { setPage(1); setApplied((n) => n + 1) }}>{t('cloudflare.ai_platform.logs_apply')}</Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => { setStatus(''); setProvider(''); setModel(''); setFrom(''); setTo(''); setPage(1); setApplied((n) => n + 1) }}
        >
          {t('cloudflare.ai_platform.logs_reset')}
        </Button>
      </div>
      {loading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
      {error ? <AiError message={error} onRetry={() => setApplied((n) => n + 1)} /> : null}
      {!loading && !error && result && result.items.length === 0 ? (
        <AiEmpty>
          {t('cloudflare.ai_platform.logs_empty')} {t('cloudflare.ai_platform.logs_empty_hint')}
        </AiEmpty>
      ) : null}
      {result && result.items.length > 0 ? (
        <TableScroll label={t('cloudflare.ai_platform.section_logs')}>
          <Table>
            <THead>
              <Tr>
                <Th>{t('cloudflare.ai_platform.logs_time')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_status')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_provider')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_model')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_duration')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_tokens')}</Th>
                <Th>{t('cloudflare.ai_platform.logs_cost')}</Th>
              </Tr>
            </THead>
            <TBody>
              {result.items.map((log) => (
                <Tr key={log.id}>
                  <Td>
                    <button type="button" className="underline-offset-2 hover:underline" onClick={() => {
                      aiGatewayPlatformApi.log(accountId, gatewayId, log.id)
                        .then(setDetail)
                        .catch((reason: unknown) => setError(permissionText(reason, t('cloudflare.ai_platform.plan_unsupported'))))
                    }}
                    >
                      {when(log.created_at)}
                    </button>
                  </Td>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={log.success ? 'success' : 'danger'}>{log.success ? t('cloudflare.ai_platform.logs_success') : t('cloudflare.ai_platform.logs_error')}</Badge>
                      {log.cached ? <Badge tone="accent">{t('cloudflare.ai_platform.logs_cached')}</Badge> : null}
                    </span>
                  </Td>
                  <Td>{log.provider || '—'}</Td>
                  <Td className="max-w-[16rem] truncate" title={log.model}>{log.model || '—'}</Td>
                  <Td>{t('cloudflare.ai_platform.duration_ms', { value: log.duration })}</Td>
                  <Td>{number(log.tokens_in ?? 0)} / {number(log.tokens_out ?? 0)}</Td>
                  <Td>{typeof log.cost === 'number' ? log.cost : '—'}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      ) : null}
      {result ? <Pager page={result} onPage={setPage} label={t('cloudflare.ai_platform.page', { page: result.page, pages: result.totalPages })} /> : null}
      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={t('cloudflare.ai_platform.logs_detail')}
        width={820}
        footer={<Button variant="secondary" onClick={() => setDetail(null)}>{uiT('common.close')}</Button>}
      >
        {detail ? <LogDetail accountId={accountId} gatewayId={gatewayId} log={detail} /> : null}
      </Modal>
    </AiPanel>
  )
}

function LogDetail({ accountId, gatewayId, log }: { accountId: string; gatewayId: string; log: PlatformLogDetail }) {
  const t = useCfT()
  const [kind, setKind] = useState<'request' | 'response' | 'none'>('none')
  const [payload, setPayload] = useState<{ body: string; truncated: boolean; size: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (kind === 'none') { setPayload(null); return }
    let cancelled = false
    aiGatewayPlatformApi.logPayload(accountId, gatewayId, log.id, kind)
      .then((body) => { if (!cancelled) { setPayload(body); setError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        const details = (reason as { details?: { upstream_status?: number } } | null)?.details
        if (details?.upstream_status === 404) { setPayload({ body: '', truncated: false, size: 0 }); setError(null) }
        else setError(cfErrorText(reason))
      })
    return () => { cancelled = true }
  }, [accountId, gatewayId, log.id, kind])

  return (
    <div className="space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2">
        <GatewayField label={t('cloudflare.ai_platform.gateway_id')}>{log.id}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.logs_time')}>{when(log.created_at)}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.logs_provider')}>{log.provider || '—'}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.logs_model')}>{log.model || '—'}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.logs_duration')}>{t('cloudflare.ai_platform.duration_ms', { value: log.duration })}</GatewayField>
        <GatewayField label={t('cloudflare.ai_platform.logs_tokens')}>{number(log.tokens_in ?? 0)} / {number(log.tokens_out ?? 0)}</GatewayField>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={kind === 'request' ? 'primary' : 'secondary'} onClick={() => setKind('request')}>
          {t('cloudflare.ai_platform.logs_request')}
        </Button>
        <Button size="sm" variant={kind === 'response' ? 'primary' : 'secondary'} onClick={() => setKind('response')}>
          {t('cloudflare.ai_platform.logs_response')}
        </Button>
      </div>
      {error ? <AiError message={error} /> : null}
      {kind !== 'none' && payload ? (
        <div className="space-y-1">
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('cloudflare.ai_platform.logs_payload_size', { size: number(payload.size) })}
            {payload.truncated ? ` · ${t('cloudflare.ai_platform.logs_payload_truncated')}` : ''}
          </p>
          <pre className="max-h-[50vh] overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)] whitespace-pre-wrap break-words">
            {payload.body}
          </pre>
        </div>
      ) : null}
    </div>
  )
}
