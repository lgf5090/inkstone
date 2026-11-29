import type { Env } from '../env'
import { parseOthersSettings } from '@shared/imgbed/settings'
import { purgeTokens } from './tokens'
import { resolveSessionChannel } from './channels'
import { abortMultipart, deleteDiscordMessage, deleteTelegramMessage } from './storage'
import { deleteUploadParts, expiredTrashFiles, getSettingsGroup, listUploadParts } from './store'
import { purgeFiles } from './trash'
import { imgbedMetric } from './metrics'

const TRASH_PURGE_BATCH_SIZE = 100
const DAY_MS = 86_400_000

export async function purgeExpiredTrash(env: Env, now = Date.now()): Promise<number> {
  const settings = parseOthersSettings(await getSettingsGroup(env.DB, 'others'))
  const cutoff = now - settings.trash.retentionDays * DAY_MS
  const files = await expiredTrashFiles(env.DB, cutoff, TRASH_PURGE_BATCH_SIZE)
  if (!files.length) return 0
  const result = await purgeFiles(env, files)
  for (const failure of result.failed) {
    imgbedMetric('warn', 'maintenance.failure', { stage: 'trash-cleanup', fileId: failure.id, error: failure.error })
  }
  return result.deletedIds.length
}

export async function runImgbedMaintenance(env: Env, now = Date.now()): Promise<{ sessions: number; tokens: number; trash: number }> {
  const sessions = await env.DB.prepare(
    "SELECT id, object_key, remote_upload_id, channel, channel_name, channel_id FROM imgbed_upload_sessions WHERE expires_at < ?1 AND status <> 'completed'",
  ).bind(now).all<{ id: string; object_key: string; remote_upload_id: string; channel: string; channel_name: string; channel_id: string }>()
  let removed = 0
  for (const session of sessions.results ?? []) {
    const channel = await resolveSessionChannel(env, env.DB, { channel: session.channel, channelName: session.channel_name, channelId: session.channel_id })
    try {
      if ((session.channel === 'cfr2' || session.channel === 's3') && channel && session.remote_upload_id) {
        await abortMultipart(env, channel, { uploadId: session.remote_upload_id, objectKey: session.object_key })
      }
      if ((session.channel === 'telegram' || session.channel === 'discord') && channel) {
        const parts = await listUploadParts(env.DB, session.id)
        for (const part of parts) {
          if (!part.messageId) continue
          const result = session.channel === 'discord'
            ? deleteDiscordMessage(channel, part.messageId)
            : deleteTelegramMessage(channel, part.messageId)
          await result.catch((error) => imgbedMetric('warn', 'maintenance.failure', { stage: 'chunk-cleanup', channel: session.channel, error: (error as Error).message }))
        }
      }
    } catch (error) {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'session-cleanup', channel: session.channel, error: (error as Error).message })
    }
    await deleteUploadParts(env.DB, session.id)
    await env.DB.prepare('DELETE FROM imgbed_upload_sessions WHERE id = ?1').bind(session.id).run()
    removed++
  }
  await env.DB.prepare('DELETE FROM imgbed_upload_parts WHERE session_id IN (SELECT id FROM imgbed_upload_sessions WHERE expires_at < ?1 AND status = ?2)').bind(now, 'completed').run()
  await env.DB.prepare("DELETE FROM imgbed_upload_sessions WHERE expires_at < ?1 AND status = 'completed'").bind(now).run()
  const tokens = await purgeTokens(env.DB, now)
  const trash = await purgeExpiredTrash(env, now)
  if (removed || tokens || trash) imgbedMetric('info', 'maintenance.sweep', { sessions: removed, tokens, trash })
  return { sessions: removed, tokens, trash }
}

export async function runImgbedMaintenanceSafely(env: Env): Promise<{ sessions: number; tokens: number; trash: number } | null> {
  try {
    return await runImgbedMaintenance(env)
  } catch (error) {
    imgbedMetric('error', 'maintenance.failure', { stage: 'sweep', error: (error as Error).message })
    return null
  }
}
