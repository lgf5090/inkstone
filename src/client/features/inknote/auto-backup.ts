const BACKUP_ERROR_KEY = 'inknote-backup-error'
const AUTO_SNAPSHOT_DELAY = 45_000
const AUTO_SNAPSHOT_RETRY_DELAY = 5 * 60 * 1000

interface StoredBackupError {
  message: string
  retryAt: number
}

export function readStoredBackupError(): StoredBackupError | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(BACKUP_ERROR_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredBackupError>
    return typeof value.message === 'string' && typeof value.retryAt === 'number' ? value as StoredBackupError : null
  } catch (error) {
    console.warn('[inkstone] Could not read the automatic backup error:', error)
    return null
  }
}

function writeBackupError(value: StoredBackupError | null): void {
  if (typeof localStorage === 'undefined') return
  try {
    if (value) localStorage.setItem(BACKUP_ERROR_KEY, JSON.stringify(value))
    else localStorage.removeItem(BACKUP_ERROR_KEY)
  } catch (error) {
    console.warn('[inkstone] Could not persist the automatic backup error:', error)
  }
}

export function createAutoBackup(
  createSnapshot: () => Promise<unknown>,
  onState: (error: string | null, retryAt: number) => void,
  describeError: (error: unknown) => string,
) {
  const storedError = readStoredBackupError()
  let lastSnapshotAt = Date.now()
  let retryAt = storedError?.retryAt ?? 0
  let inFlight = false

  async function maybe(autoBackup: boolean): Promise<void> {
    const now = Date.now()
    if (!autoBackup || inFlight || now < retryAt || now - lastSnapshotAt < AUTO_SNAPSHOT_DELAY) return
    inFlight = true
    try {
      await createSnapshot()
      lastSnapshotAt = Date.now()
      retryAt = 0
      writeBackupError(null)
      onState(null, 0)
    } catch (error) {
      retryAt = Date.now() + AUTO_SNAPSHOT_RETRY_DELAY
      const backupError = describeError(error)
      writeBackupError({ message: backupError, retryAt })
      onState(backupError, retryAt)
      console.warn('[inkstone] Automatic snapshot failed; a retry is scheduled:', error)
    } finally {
      inFlight = false
    }
  }

  return {
    initialError: storedError?.message ?? null,
    initialRetryAt: storedError?.retryAt ?? 0,
    maybe,
    async retry(): Promise<void> {
      lastSnapshotAt = 0
      retryAt = 0
      await maybe(true)
    },
  }
}
