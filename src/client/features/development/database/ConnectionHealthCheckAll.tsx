import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { IconButton } from '../../../components/primitives'
import { testConnection } from './api'
import { recordConnectionHealth } from './connection-metadata'

export function ConnectionHealthCheckAll({ connections }: { connections: DatabaseConnectionView[] }) {
  const [running, setRunning] = useState(false)
  if (connections.length === 0) return null

  const runAll = async () => {
    setRunning(true)
    try {
      await Promise.allSettled(connections.map(async (connection) => {
        const started = Date.now()
        try {
          const result = await testConnection({ type: connection.type, connectionId: connection.id })
          recordConnectionHealth(connection.id, { ok: result.ok, latencyMs: result.latencyMs })
        } catch {
          recordConnectionHealth(connection.id, { ok: false, latencyMs: Date.now() - started })
        }
      }))
    } finally {
      setRunning(false)
    }
  }

  return (
    <IconButton
      label={t('development.database.app.health_test_all')}
      size="sm"
      disabled={running}
      onClick={() => void runAll()}
    >
      <RefreshCw size={14} className={running ? 'animate-spin' : undefined} />
    </IconButton>
  )
}