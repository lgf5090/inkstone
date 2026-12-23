import type { DatabaseDriverType } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { getDatabaseCapabilities } from './drivers'

export function databaseCapabilitySummary(type: DatabaseDriverType): string {
  const capabilities = getDatabaseCapabilities(type)
  if (type === 'd1') {
    return t('development.database.capability.summary_d1', {
      sqlKb: capabilities.maxSqlBytes / 1024,
      parameters: capabilities.maxParameters,
      rows: capabilities.maxResultRows,
      mb: capabilities.maxResultBytes / (1024 * 1024),
    })
  }
  if (type === 'turso') {
    return t('development.database.capability.summary_turso', {
      sqlBytes: capabilities.maxSqlBytes,
      parameters: capabilities.maxParameters,
      rows: capabilities.maxResultRows,
      mb: capabilities.maxResultBytes / (1024 * 1024),
    })
  }
  return t('development.database.capability.summary_sqlite')
}

export function databaseCapabilityReason(
  type: DatabaseDriverType,
  reason: 'canCancelQuery' | 'supportsForeignKeyToggle' | 'supportsSchemaRebuild',
): string | undefined {
  if (!getDatabaseCapabilities(type).unavailableCapabilities.includes(reason)) return undefined
  if (reason === 'canCancelQuery') {
    if (type === 'd1') return t('development.database.capability.cancel_d1')
    if (type === 'turso') return t('development.database.capability.cancel_turso')
    return t('development.database.capability.cancel_sqlite')
  }
  if (reason === 'supportsForeignKeyToggle') {
    if (type === 'd1') return t('development.database.capability.foreign_keys_d1')
    if (type === 'turso') return t('development.database.capability.foreign_keys_turso')
  }
  return undefined
}
