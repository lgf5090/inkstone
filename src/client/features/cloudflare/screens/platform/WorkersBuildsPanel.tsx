/**
 * Workers Builds: pick a build-configured Worker (by tag), read its recent builds, inspect logs and
 * cancel a queued or running build.
 */
import { useEffect, useState } from 'react'
import { RefreshCw, XCircle } from 'lucide-react'
import { LoadingBlock } from '../../../../components/feedback'
import { Modal, confirm } from '../../../../components/overlay'
import { Badge, Button, IconButton } from '../../../../components/primitives'
import { SelectMenu } from '../../../../components/select-menu'
import { t as uiT } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { buildsApi, type BuildLog, type BuildWorker, type WorkerBuild } from '../../api/builds'
import { cfErrorText } from '../../api/client'
import { useCfT } from '../../i18n'
import { TBody, Table, TableScroll, Td, THead, Th, Tr } from '../../components/Table'
import { Panel, PanelEmpty, PanelError } from '../dashboard/Panel'

function outcomeTone(outcome: string, status: string): 'success' | 'danger' | 'warning' | 'neutral' {
  if (outcome === 'success') return 'success'
  if (outcome === 'fail' || outcome === 'cancelled' || outcome === 'terminated') return 'danger'
  if (status === 'running' || status === 'queued') return 'warning'
  return 'neutral'
}

export function WorkersBuildsPanel({ accountId, readOnly }: { accountId: string; readOnly: boolean }) {
  const tcf = useCfT()
  const toast = useUi((state) => state.toast)
  const [workers, setWorkers] = useState<BuildWorker[]>([])
  const [workerTag, setWorkerTag] = useState('')
  const [builds, setBuilds] = useState<WorkerBuild[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const [logsFor, setLogsFor] = useState<WorkerBuild | null>(null)
  const [logLines, setLogLines] = useState<BuildLog[]>([])
  const [logCursor, setLogCursor] = useState('')
  const [logsLoading, setLogsLoading] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    buildsApi.workers(accountId)
      .then((body) => {
        if (cancelled) return
        setWorkers(body.workers)
        setWorkerTag((current) => current || body.workers[0]?.tag || '')
      })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, nonce])

  useEffect(() => {
    if (!workerTag) {
      setBuilds([])
      return
    }
    let cancelled = false
    setLoading(true)
    setError('')
    buildsApi.builds(accountId, workerTag)
      .then((body) => { if (!cancelled) setBuilds(body.builds) })
      .catch((reason: unknown) => { if (!cancelled) setError(cfErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, workerTag, nonce])

  async function cancel(build: WorkerBuild): Promise<void> {
    const ok = await confirm({
      title: tcf('cloudflare.platform.builds.cancel'),
      description: tcf('cloudflare.platform.builds.cancel_confirm', { id: build.uuid }),
      confirmLabel: tcf('cloudflare.platform.builds.cancel'),
      cancelLabel: uiT('common.cancel'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(build.uuid)
    try {
      await buildsApi.cancel(accountId, build.uuid)
      toast({ title: tcf('cloudflare.platform.builds.cancelled'), tone: 'success' })
      setNonce((value) => value + 1)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setBusy('')
    }
  }

  async function openLogs(build: WorkerBuild, cursor = ''): Promise<void> {
    setLogsFor(build)
    setLogsLoading(true)
    try {
      const body = await buildsApi.logs(accountId, build.uuid, cursor)
      setLogLines((current) => cursor ? [...current, ...body.lines] : body.lines)
      setLogCursor(body.cursor)
    } catch (reason) {
      toast({ title: uiT('common.action_failed'), description: cfErrorText(reason), tone: 'danger' })
    } finally {
      setLogsLoading(false)
    }
  }

  const workerOptions = workers.map((worker) => ({ value: worker.tag, label: worker.name }))

  return (
    <Panel
      title={tcf('cloudflare.platform.builds.title')}
      actions={(
        <div className="flex items-center gap-2">
          <SelectMenu
            label={tcf('cloudflare.platform.builds.worker')}
            value={workerTag}
            options={workerOptions}
            onChange={setWorkerTag}
            size="sm"
            width={180}
          />
          <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} onClick={() => setNonce((value) => value + 1)}>
            {uiT('common.refresh')}
          </Button>
        </div>
      )}
    >
      {workers.length === 0 && !loading && !error ? (
        <PanelEmpty>{tcf('cloudflare.platform.builds.no_workers')}</PanelEmpty>
      ) : loading && !builds.length ? <LoadingBlock /> : error ? (
        <PanelError message={error} onRetry={() => setNonce((value) => value + 1)} />
      ) : builds.length === 0 ? (
        <PanelEmpty>{tcf('cloudflare.platform.builds.empty')}</PanelEmpty>
      ) : (
        <TableScroll label={tcf('cloudflare.platform.builds.title')}>
          <Table>
            <THead>
              <Tr>
                <Th>{tcf('cloudflare.platform.builds.branch')}</Th>
                <Th>{tcf('cloudflare.platform.builds.commit')}</Th>
                <Th>{tcf('cloudflare.platform.builds.status')}</Th>
                <Th>{tcf('cloudflare.platform.created')}</Th>
                <Th>{tcf('cloudflare.platform.actions')}</Th>
              </Tr>
            </THead>
            <TBody>
              {builds.map((build) => (
                <Tr key={build.uuid}>
                  <Td>{build.branch || '—'}</Td>
                  <Td className="font-mono text-[length:var(--text-11)]">{build.commitHash.slice(0, 12) || '—'}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={outcomeTone(build.outcome, build.status)}>{build.outcome || build.status || '—'}</Badge>
                      {build.outcome ? <Badge tone="neutral">{build.status || '—'}</Badge> : null}
                    </div>
                  </Td>
                  <Td className="text-[var(--text-tertiary)]">{build.createdOn || '—'}</Td>
                  <Td>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => void openLogs(build)}>
                        {tcf('cloudflare.platform.builds.logs')}
                      </Button>
                      {build.status === 'running' || build.status === 'queued' ? (
                        <IconButton
                          label={tcf('cloudflare.platform.builds.cancel')}
                          size="xs"
                          variant="ghost"
                          disabled={readOnly || busy === build.uuid}
                          onClick={() => void cancel(build)}
                        >
                          <XCircle size={13} />
                        </IconButton>
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </TableScroll>
      )}

      <Modal
        open={logsFor !== null}
        onClose={() => setLogsFor(null)}
        title={tcf('cloudflare.platform.builds.logs_title', { id: logsFor?.uuid ?? '' })}
        width={760}
      >
        {logsLoading && logLines.length === 0 ? <LoadingBlock /> : logLines.length === 0 ? (
          <PanelEmpty>{tcf('cloudflare.platform.builds.no_logs')}</PanelEmpty>
        ) : (
          <div className="space-y-2">
            <pre className="max-h-[60vh] overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-3 font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
              {logLines.map((line) => `${line.ts ? `[${new Date(line.ts * 1000).toISOString()}] ` : ''}${line.line}`).join('\n')}
            </pre>
            {logCursor ? (
              <div className="flex justify-end">
                <Button size="sm" variant="secondary" loading={logsLoading} onClick={() => logsFor ? void openLogs(logsFor, logCursor) : undefined}>
                  {tcf('cloudflare.platform.builds.load_more')}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </Modal>
    </Panel>
  )
}
