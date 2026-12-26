/**
 * Which scheduled job group a cron trigger belongs to.
 *
 * Heavy maintenance used to share the top-of-hour minute fire with every reminder and webhook
 * sweep, so a slow backup or retention job could crowd out time-sensitive deliveries inside the
 * same Worker invocation's CPU budget. Each group now has its own trigger and its own invocation.
 */
export const SCHEDULED_CRON = {
  minute: '* * * * *',
  notesTrash: '15 * * * *',
  maintenance: '30 * * * *',
} as const

export type ScheduledSlot = 'minute' | 'notes-trash' | 'maintenance'

/**
 * Maps a trigger to the work it is allowed to run. Unknown trigger strings (local invocations or
 * a deployment whose config drifted) fall back to the minute of the hour so no maintenance group
 * is ever left unreachable.
 */
export function scheduledSlot(cron: string | undefined, scheduledTime: number): ScheduledSlot {
  if (cron === SCHEDULED_CRON.notesTrash) return 'notes-trash'
  if (cron === SCHEDULED_CRON.maintenance) return 'maintenance'
  if (cron === SCHEDULED_CRON.minute) return 'minute'
  const minute = new Date(scheduledTime).getUTCMinutes()
  if (minute === 15) return 'notes-trash'
  if (minute === 30) return 'maintenance'
  return 'minute'
}