/** Database studio connection read/write guards and unlock state. */
import { useEffect, useState } from 'react'
import { t } from '../../../lib/i18n'
import { confirm } from '../../../components/overlay'
import { updateConnectionFlags, unlockConnection } from './api'
import { DEFAULT_GUARD, loadGuards, saveGuards, type ConnectionGuard } from './guards'
import type { DatabaseConnectionView } from '@shared/development/database/types'
import type { LocalSqliteOpenFile } from './drivers'
import type { StudioSelection } from './types'
import type { Dispatch, SetStateAction } from 'react'

interface StudioGuardsParams {
  selection: StudioSelection | null
  localFile: LocalSqliteOpenFile | null
  activeSaved: DatabaseConnectionView | null
  setConnections: Dispatch<SetStateAction<DatabaseConnectionView[]>>
  refreshConnections: () => Promise<void>
  sessionReadOnly: boolean
  notify: (title: string, description?: string, tone?: 'default' | 'success' | 'warning' | 'danger') => void
  notifyError: (message: string) => void
}

export function useStudioGuards({
  selection,
  localFile,
  activeSaved,
  setConnections,
  refreshConnections,
  sessionReadOnly,
  notify,
  notifyError,
}: StudioGuardsParams) {
  const [guards, setGuards] = useState<Record<string, ConnectionGuard>>(loadGuards)
  const [unlocks, setUnlocks] = useState<Record<string, number>>({})
  const [unlockAsk, setUnlockAsk] = useState<{ resolve: (ok: boolean) => void } | null>(null)

  const guardKey = selection?.kind === 'saved'
    ? `saved:${selection.id}`
    : selection?.kind === 'local' ? `local:${localFile?.opfsId ?? selection.name}` : null
  const localGuard = guardKey ? guards[guardKey] : undefined
  const guard = selection?.kind === 'saved'
    ? {
        readOnly: activeSaved?.readOnly ?? false,
        production: activeSaved?.production ?? false,
      }
    : localGuard ?? DEFAULT_GUARD
  const unlockedUntil = selection?.kind === 'saved'
    ? activeSaved?.unlockedUntil
    : guardKey ? unlocks[guardKey] : undefined
  const unlocked = Boolean(unlockedUntil && unlockedUntil > Date.now())

  useEffect(() => {
    if (!guardKey || !unlockedUntil || unlockedUntil <= Date.now()) return
    const timeout = setTimeout(() => {
      if (selection?.kind === 'saved') {
        void refreshConnections()
        return
      }
      setUnlocks((current) => {
        if (!(guardKey in current)) return current
        const next = { ...current }
        delete next[guardKey]
        return next
      })
    }, unlockedUntil - Date.now())
    return () => clearTimeout(timeout)
  }, [guardKey, unlockedUntil, selection?.kind, refreshConnections])

  const updateGuard = (patch: Partial<ConnectionGuard>) => {
    if (!guardKey) return
    if (selection?.kind === 'saved' && activeSaved) {
      const next = { ...activeSaved, ...patch }
      setConnections((current) => current.map((entry) => entry.id === activeSaved.id ? next : entry))
      void updateConnectionFlags(activeSaved.id, patch)
        .then((saved) => setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry)))
        .catch((error) => notifyError(error instanceof Error ? error.message : String(error)))
      return
    }
    const next = { ...guards, [guardKey]: { ...guard, ...patch } }
    setGuards(next)
    saveGuards(next)
    if (patch.readOnly === true) {
      setUnlocks((current) => {
        if (!(guardKey in current)) return current
        const copy = { ...current }
        delete copy[guardKey]
        return copy
      })
    }
  }

  const lockNow = () => {
    if (!guardKey) return
    if (selection?.kind === 'saved' && activeSaved) {
      void unlockConnection(activeSaved.id, 0)
        .then((saved) => setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry)))
        .catch((error) => notifyError(error instanceof Error ? error.message : String(error)))
      return
    }
    setUnlocks((current) => {
      const next = { ...current }
      delete next[guardKey]
      return next
    })
  }

  const ensureWritable = async (): Promise<boolean> => {
    if (sessionReadOnly) {
      notify(t('development.database.app.read_only_blocked'), undefined, 'warning')
      return false
    }
    if (guard.readOnly && !unlocked) {
      const ok = await new Promise<boolean>((resolve) => setUnlockAsk({ resolve }))
      if (!ok) {
        notify(t('development.database.guard.cancelled'), undefined, 'warning')
        return false
      }
    }
    if (guard.production) {
      return await confirm({
        title: t('development.database.guard.prod_title', { name: activeSaved?.name ?? localFile?.name ?? '' }),
        description: t('development.database.guard.prod_description'),
        confirmLabel: t('development.database.guard.prod_confirm'),
        tone: 'danger',
      })
    }
    return true
  }

  const finishUnlock = (minutes: number | null) => {
    const ask = unlockAsk
    setUnlockAsk(null)
    if (!ask) return
    if (minutes === null) {
      ask.resolve(false)
      return
    }
    if (selection?.kind === 'saved' && activeSaved) {
      void unlockConnection(activeSaved.id, minutes)
        .then((saved) => {
          setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry))
          ask.resolve(true)
        })
        .catch((error) => {
          notifyError(error instanceof Error ? error.message : String(error))
          ask.resolve(false)
        })
      return
    }
    if (guardKey) setUnlocks((current) => ({ ...current, [guardKey]: Date.now() + minutes * 60_000 }))
    ask.resolve(true)
  }

  return {
    guards,
    setGuards,
    guardKey,
    guard,
    unlockedUntil,
    unlocked,
    unlockAsk,
    setUnlockAsk,
    updateGuard,
    lockNow,
    ensureWritable,
    finishUnlock,
  }
}
