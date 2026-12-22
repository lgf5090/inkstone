/** Shared types, formatting helpers, and dialog shell for the Worker settings drawer. */
import { type ReactNode } from 'react'
import { Modal } from '../../../../components/overlay'
import { type WorkerDeployment } from '../../api/workers'
import { formatDateTime } from '../../lib/format'
export type SettingsTab = 'secrets' | 'schedules' | 'domains' | 'subdomain' | 'settings' | 'routes' | 'source' | 'deployments'

export interface SecretForm {
  name: string
  type: 'plain_text' | 'secret_text'
  value: string
}

export interface SecretRow {
  name: string
  type: 'plain_text' | 'secret_text'
  value: string
}

export const CRON_PRESETS = [
  { key: 'cloudflare.worker_settings.cron_presets.every_minute', value: '* * * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.every5_min', value: '*/5 * * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.every15_min', value: '*/15 * * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.every30_min', value: '*/30 * * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.every_hour', value: '0 * * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.every2_hour', value: '0 */2 * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.daily0', value: '0 0 * * *' },
  { key: 'cloudflare.worker_settings.cron_presets.weekly0', value: '0 0 * * 0' },
  { key: 'cloudflare.worker_settings.cron_presets.monthly1', value: '0 0 1 * *' },
] as const

export function dateText(value: string | null | undefined): string {
  if (!value) return '—'
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? formatDateTime(ms) : value
}

export function deploymentList(value: WorkerDeployment[] | { deployments?: WorkerDeployment[]; items?: WorkerDeployment[] }): WorkerDeployment[] {
  if (Array.isArray(value)) return value
  return value.deployments ?? value.items ?? []
}

export function ModalShell({
  open,
  title,
  onClose,
  footer,
  children,
}: {
  open: boolean
  title: string
  onClose: () => void
  footer: ReactNode
  children: ReactNode
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={520} footer={footer}>
      {children}
    </Modal>
  )
}
