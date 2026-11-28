import type { Env } from '../env'
import type { ImgbedFile } from '@shared/imgbed/model'
import { resolveFileChannel } from './channels'
import { deleteFileRows } from './store'
import { deleteWholeFile } from './storage'

export interface PurgeFilesResult {
  deletedIds: string[]
  failed: { id: string; error: string }[]
}

/** Remove stored objects before their metadata; a failed object delete leaves a retryable trash row. */
export async function purgeFiles(env: Env, files: readonly ImgbedFile[]): Promise<PurgeFilesResult> {
  const channels = new Map<string, Awaited<ReturnType<typeof resolveFileChannel>>>()
  const deletedIds: string[] = []
  const failed: PurgeFilesResult['failed'] = []
  for (const file of files) {
    try {
      if (file.source !== 'external') {
        const key = `${file.source}:${file.channelId || file.channelName}`
        if (!channels.has(key)) channels.set(key, await resolveFileChannel(env, env.DB, file))
        const channel = channels.get(key)
        if (!channel) throw new Error('channel_not_configured')
        await deleteWholeFile(env, channel, file)
      }
      deletedIds.push(file.id)
    } catch (error) {
      failed.push({ id: file.id, error: error instanceof Error ? error.message : 'delete_failed' })
    }
  }
  await deleteFileRows(env.DB, deletedIds)
  return { deletedIds, failed }
}
