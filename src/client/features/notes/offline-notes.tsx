import { CloudDownload, CloudOff } from 'lucide-react'
import { OFFLINE_NOTES_MAX } from '@shared/constants'
import type { NoteSummary } from '@shared/types'
import { confirm, type MenuItem } from '../../components/overlay'
import { noteData } from './note-data'
import { localDb } from '../../lib/db'
import { cacheNoteAttachments, estimateNoteAttachmentSize, quotaBytesFromMb } from '../../lib/offline-attachments'
import { t } from '../../lib/i18n'
import { useNotes } from '../../store/notes'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function toggleOfflineNoteId(current: readonly string[], id: string, pinned: boolean): string[] {
  const remaining = current.filter((entry) => entry !== id)
  if (!pinned) return remaining
  return [id, ...remaining].slice(0, OFFLINE_NOTES_MAX)
}

async function persistOfflineIds(ids: string[]): Promise<void> {
  const session = useSession.getState()
  await session.updateSettings({ notes: { ...session.settings.notes, offlineNoteIds: ids } })
}

export async function pinNoteForOffline(id: string): Promise<void> {
  const note = useNotes.getState().notes[id]
  if (!note || note.isEncrypted || note.deletedAt) return
  try {
    const full = await noteData.get(id)
    await localDb.setContent(id, { content: full.content, rev: full.rev, updatedAt: full.updatedAt })
    const current = useSession.getState().settings.notes.offlineNoteIds ?? []
    const replacing = !current.includes(id) && current.length >= OFFLINE_NOTES_MAX
    await persistOfflineIds(toggleOfflineNoteId(current, id, true))
    const notesSettings = useSession.getState().settings.notes
    const candidates = await estimateNoteAttachmentSize(full.content)
    let includeAttachments = false
    if (candidates.length > 0) {
      const total = candidates.reduce((sum, file) => sum + file.size, 0)
      includeAttachments = await confirm({
        title: t('notes.offline_include_attachments_title'),
        description: t('notes.offline_include_attachments_desc', { value0: String(candidates.length), value1: formatBytes(total) }),
        confirmLabel: t('notes.offline_include_attachments'),
        cancelLabel: t('notes.offline_text_only'),
      })
    }
    const descriptions: string[] = []
    if (replacing) descriptions.push(t('notes.offline_pinned_replaced'))
    if (includeAttachments) {
      const summary = await cacheNoteAttachments(id, candidates, quotaBytesFromMb(notesSettings.offlineAttachmentQuotaMb))
      descriptions.push(t('notes.offline_attachments_cached', { value0: String(summary.cached), value1: String(summary.total), value2: formatBytes(summary.bytes) }))
      if (summary.skippedQuota > 0) descriptions.push(t('notes.offline_attachments_skipped_quota', { value0: String(summary.skippedQuota) }))
      if (summary.skippedEncrypted > 0) descriptions.push(t('notes.offline_attachments_skipped_encrypted', { value0: String(summary.skippedEncrypted) }))
      if (summary.skippedOversize > 0) descriptions.push(t('notes.offline_attachments_skipped_oversize', { value0: String(summary.skippedOversize) }))
    }
    useUi.getState().toast({
      title: t('notes.offline_pinned'),
      ...(descriptions.length ? { description: descriptions.join(' · ') } : {}),
      tone: 'success',
    })
  }
  catch (error) {
    useUi.getState().toast({
      title: t('notes.offline_pin_failed'),
      description: error instanceof Error ? error.message : String(error),
      tone: 'danger',
    })
  }
}

export async function unpinNoteForOffline(id: string): Promise<void> {
  try {
    const current = useSession.getState().settings.notes.offlineNoteIds ?? []
    await persistOfflineIds(toggleOfflineNoteId(current, id, false))
  }
  catch (error) {
    useUi.getState().toast({
      title: t('notes.offline_unpin_failed'),
      description: error instanceof Error ? error.message : String(error),
      tone: 'danger',
    })
  }
}

export async function prefetchOfflineNotes(ids: readonly string[]): Promise<void> {
  const contents = useNotes.getState().contents
  const missing = ids.filter((id) => contents[id] === undefined && useNotes.getState().notes[id] && !useNotes.getState().notes[id]?.isEncrypted)
  for (let offset = 0; offset < missing.length; offset += 4) {
    await Promise.all(missing.slice(offset, offset + 4).map(async (id) => {
      try {
        const note = await noteData.get(id)
        await localDb.setContent(id, { content: note.content, rev: note.rev, updatedAt: note.updatedAt })
      }
      catch (error) {
        console.warn('[inkstone] Offline note prefetch failed:', id, error)
      }
    }))
  }
}

export function offlineNoteMenuItems(note: NoteSummary): MenuItem[] {
  if (note.deletedAt || note.isEncrypted) return []
  const pinned = (useSession.getState().settings.notes.offlineNoteIds ?? []).includes(note.id)
  return [{
    id: pinned ? 'offline-unpin' : 'offline-pin',
    label: t(pinned ? 'notes.offline_unpin' : 'notes.offline_pin'),
    icon: pinned ? <CloudOff size={13}/> : <CloudDownload size={13}/>,
    separatorBefore: true,
    onSelect: () => void (pinned ? unpinNoteForOffline(note.id) : pinNoteForOffline(note.id)),
  }]
}

export function useOfflineGate(): { offline: boolean; reason: string | undefined } {
  // Only an explicit `false` counts as offline: partial test stores and the first render before
  // connectivity is known carry no flag, and they must not lock every online-only control.
  const offline = useNotes((state) => state.online === false)
  return { offline, reason: offline ? t('notes.offline_action_unavailable') : undefined }
}

export function offlineGateMenuItem(offline: boolean, reason: string | undefined): Pick<MenuItem, 'disabled' | 'reason'> {
  return offline ? { disabled: true, reason } : {}
}
