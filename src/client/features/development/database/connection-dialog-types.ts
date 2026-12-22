import type { DatabaseConnectionView } from '@shared/development/database/types'
import type { LocalSqliteRecent } from './drivers'

export type ConnectionType = 'd1' | 'turso' | 'sqlite'

export interface ConnectionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: DatabaseConnectionView | null
  onSaved: (connection: DatabaseConnectionView) => void
  onLocalFile: (file: File, handle?: FileSystemFileHandle) => void
  onError: (message: string) => void
  recentLocalFiles?: LocalSqliteRecent[]
  onOpenRecentLocal?: (id: string) => void
}

