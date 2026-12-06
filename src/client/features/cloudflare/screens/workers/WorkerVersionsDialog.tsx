/**
 * Worker versions and percentage deployments.
 *
 * A deployment names one or more versions; the percentages must total 100. The dialog therefore
 * keeps the current 100% version as the remainder whenever the target is rolled out to less than
 * everything, and a rollback is just a 100% deployment of the version that was serving before.
 */
import { useEffect, useMemo, useState } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { Field, Input } from '../../../../components/form'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { useUi } from '../../../../store/ui'
import { cfErrorText } from '../../api/client'
import {
  workersApi,
  type WorkerDeployment,
  type WorkerVersion,
} from '../../api/workers'
import { useCfT } from '../../i18n'
import { formatDateTime } from '../../lib/format'

function shortId(value: string | undefined): string {
  return value ? value.slice(0, 8) : '—'
}

function versionLabel(version: WorkerVersion): string {
  return `#${version.number ?? '—'} · ${shortId(version.id)}`
}

export function WorkerVersionsDialog({
  open,
  accountId,
  name,
  onClose,
  onChanged,
}: {
  open: boolean
  accountId: string
  name: string
  onClose: () => void
  onChanged?: () => void
}) {
  const t = useCfT()
  const toast = useUi((state) => state.toast)
  const [versions, setVersions] = useState<WorkerVersion[]>([])
  const [deployments, setDeployments] = useState<WorkerDeployment[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [target, setTarget] = useState('')
  const [percentage, setPercentage] = useState('100')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    Promise.all([
      workersApi.getVersions(accountId, name),
      workersApi.getDeployments(accountId, name),
    ])
      .then(([versionBody, deploymentBody]) => {
        if (cancelled) return
        setVersions(Array.isArray(versionBody) ? versionBody : versionBody.versions ?? versionBody.items ?? [])
        setDeployments(Array.isArray(deploymentBody) ? deploymentBody : deploymentBody.deployments ?? deploymentBody.items ?? [])
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(cfErrorText(reason))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [open, accountId, name, reload])

  const latest = deployments[0]
  const servingId = useMemo(() => (
    latest?.versions?.find((entry) => entry.percentage === 100)?.version_id
    ?? (latest?.versions?.length === 1 ? latest.versions[0]?.version_id : undefined)
    ?? versions[0]?.id
    ?? ''
  ), [latest, versions])

  useEffect(() => {
    setTarget((current) => (
      versions.some((version) => version.id === current) ? current : versions[0]?.id ?? ''
    ))
  }, [versions])

  const percent = Math.min(100, Math.max(0, Number(percentage) || 0))
  const remainder = 100 - percent
  const remainderId = percent < 100 && servingId && servingId !== target ? servingId : ''
  const canDeploy = Boolean(target) && (percent === 100 || remainder > 0) && !busy

  async function deploy(): Promise<void> {
    if (!canDeploy) return
    const payload = percent === 100
      ? [{ version_id: target, percentage: 100 }]
      : [
        { version_id: target, percentage: percent },
        { version_id: remainderId, percentage: remainder },
      ]
    const accepted = await confirm({
      title: t('cloudflare.workers.versions.deploy_confirm'),
      description: payload.map((row) => `${shortId(row.version_id)}: ${row.percentage}%`).join(' · '),
      confirmLabel: t('cloudflare.workers.versions.deploy'),
    })
    if (!accepted) return
    setBusy(true)
    try {
      await workersApi.createDeployment(accountId, name, payload, message.trim() || undefined)
      toast({ title: t('cloudflare.workers.versions.deployed_toast'), tone: 'success' })
      setMessage('')
      setReload((value) => value + 1)
      onChanged?.()
    } catch (reason) {
      toast({ title: t('cloudflare.workers.versions.deploy_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function rollback(deployment: WorkerDeployment): Promise<void> {
    const version = deployment.versions?.reduce((best, entry) => (
      entry.percentage > (best?.percentage ?? -1) ? entry : best
    ), undefined as { version_id: string; percentage: number } | undefined)
    if (!version) return
    const accepted = await confirm({
      title: t('cloudflare.workers.versions.rollback_confirm'),
      description: `${shortId(version.version_id)}: 100%`,
      confirmLabel: t('cloudflare.workers.versions.rollback'),
      tone: 'danger',
    })
    if (!accepted) return
    setBusy(true)
    try {
      await workersApi.createDeployment(accountId, name, [{ version_id: version.version_id, percentage: 100 }])
      toast({ title: t('cloudflare.workers.versions.deployed_toast'), tone: 'success' })
      setReload((value) => value + 1)
      onChanged?.()
    } catch (reason) {
      toast({ title: t('cloudflare.workers.versions.deploy_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const versionOptions = versions.map((version) => ({ value: version.id ?? '', label: versionLabel(version) }))

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('cloudflare.workers.versions.title', { name })}
      width={760}
      dismissible={!busy}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!canDeploy} onClick={() => { void deploy() }}>
            {t('cloudflare.workers.versions.deploy')}
          </Button>
        </div>
      )}
    >
      {loading ? <LoadingBlock /> : null}
      {error ? (
        <div className="space-y-2 text-[length:var(--text-12)] text-[var(--danger)]">
          <p role="alert">{error}</p>
          <Button size="sm" variant="secondary" onClick={() => setReload((value) => value + 1)}>{t('common.retry')}</Button>
        </div>
      ) : null}
      {!loading && !error ? (
        <div className="space-y-3">
          {latest ? (
            <section className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
              <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                {t('cloudflare.workers.versions.current')}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {(latest.versions ?? []).map((entry) => (
                  <Badge key={entry.version_id} tone={entry.percentage === 100 ? 'success' : 'accent'}>
                    {shortId(entry.version_id)} · {entry.percentage}%
                  </Badge>
                ))}
              </div>
              {latest.annotations?.['workers/message'] ? (
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{latest.annotations['workers/message']}</p>
              ) : null}
            </section>
          ) : (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('cloudflare.workers.versions.no_deployments')}</p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('cloudflare.workers.versions.target')}>
              <SelectMenu
                label={t('cloudflare.workers.versions.target')}
                value={target}
                options={versionOptions}
                onChange={setTarget}
                disabled={versions.length === 0}
              />
            </Field>
            <Field label={t('cloudflare.workers.versions.percentage')} hint={t('cloudflare.workers.versions.remainder_hint', { version: shortId(remainderId), percent: remainder })}>
              <Input
                type="number"
                min={0}
                max={100}
                value={percentage}
                onChange={(event) => setPercentage(event.target.value)}
              />
            </Field>
          </div>
          <Field label={t('cloudflare.workers.versions.message')}>
            <Input value={message} maxLength={200} onChange={(event) => setMessage(event.target.value)} />
          </Field>
          {versions.length === 0 ? (
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('cloudflare.workers.versions.no_versions')}</p>
          ) : null}

          <section className="space-y-1">
            <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
              {t('cloudflare.workers.versions.history')}
            </h3>
            <ul className="divide-y divide-[var(--border-subtle)]">
              {deployments.slice(0, 8).map((deployment) => (
                <li key={deployment.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
                    <span className="text-[var(--text-tertiary)]">
                      {deployment.created_on ? formatDateTime(Date.parse(deployment.created_on)) : '—'}
                    </span>
                    {(deployment.versions ?? []).map((entry) => (
                      <span key={entry.version_id} className="rounded-full bg-[var(--bg-sunken)] px-1.5 tabular-nums">
                        {shortId(entry.version_id)} · {entry.percentage}%
                      </span>
                    ))}
                  </span>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void rollback(deployment) }}>
                    {t('cloudflare.workers.versions.rollback')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
    </Modal>
  )
}
