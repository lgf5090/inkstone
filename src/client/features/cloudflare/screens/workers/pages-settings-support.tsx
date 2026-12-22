/** Shared types, environment variable parsing, and dialog shell for the Pages settings drawer. */
import { type ReactNode } from 'react'
import { Drawer, Modal } from '../../../../components/overlay'
import { type PagesDeploymentConfig } from '../../api/workers'
import { formatDateTime } from '../../lib/format'
export type PagesTab = 'info' | 'domains' | 'env' | 'bindings' | 'deployments'

export type BindingTypeKey = 'kv_namespaces' | 'd1_databases' | 'r2_buckets' | 'ai'

/**
 * Cloudflare deletes a Pages environment variable only when its key is sent as `null`.
 * Omitting the key from the PATCH keeps the old value.
 */
export function pagesEnvDeletePatch(
  production: PagesDeploymentConfig,
  preview: PagesDeploymentConfig,
  name: string,
): Record<string, unknown> {
  return {
    production: { ...production, env_vars: { ...(production.env_vars ?? {}), [name]: null } },
    preview: { ...preview, env_vars: { ...(preview.env_vars ?? {}), [name]: null } },
  }
}

export interface BindingRow {
  typeKey: BindingTypeKey
  typeLabel: string
  name: string
  value: string
}

export const PAGE_SIZE = 10

export function dateText(value: string | null | undefined): string {
  if (!value) return '—'
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? formatDateTime(ms) : value
}

export function parseBindings(config: PagesDeploymentConfig | undefined): BindingRow[] {
  if (!config) return []
  const rows: BindingRow[] = []
  for (const [name, item] of Object.entries(config.kv_namespaces ?? {})) {
    rows.push({ typeKey: 'kv_namespaces', typeLabel: 'KV', name, value: item?.namespace_id ?? '' })
  }
  for (const [name, item] of Object.entries(config.d1_databases ?? {})) {
    rows.push({ typeKey: 'd1_databases', typeLabel: 'D1', name, value: item?.id ?? '' })
  }
  for (const [name, item] of Object.entries(config.r2_buckets ?? {})) {
    rows.push({ typeKey: 'r2_buckets', typeLabel: 'R2', name, value: item?.name ?? '' })
  }
  for (const name of Object.keys(config.ai ?? {})) {
    rows.push({ typeKey: 'ai', typeLabel: 'AI', name, value: '—' })
  }
  return rows
}

export function DrawerShell({
  open,
  onClose,
  title,
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <Drawer open={open} onClose={onClose} width={880} title={title} bodyClassName="p-3" footer={footer}>
      {children}
    </Drawer>
  )
}

export function Dialog({
  open,
  onClose,
  title,
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  footer: ReactNode
  children: ReactNode
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={520} footer={footer}>
      {children}
    </Modal>
  )
}
