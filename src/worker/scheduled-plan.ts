/**
 * Which scheduled job group an every-minute cron fire belongs to.
 *
 * Workers Free allows five cron triggers per account, so Inkstone keeps one every-minute trigger
 * and splits the heavy groups by UTC minute: :15 purges expired notes trash and :30 runs
 * whole-library maintenance. Those minutes are skipped by the minute sweeps, so every heavy group
 * still gets an invocation of its own instead of sharing the CPU budget with reminders and drains.
 */
export const SCHEDULED_CRON = {
  minute: '* * * * *',
} as const

export type ScheduledSlot = 'minute' | 'notes-trash' | 'maintenance'

/**
 * Maps an every-minute fire to the work it is allowed to run. The minute of the scheduled time is
 * the only input so a single deployment trigger can still keep the heavy groups isolated.
 */
export function scheduledSlot(scheduledTime: number): ScheduledSlot {
  const minute = new Date(scheduledTime).getUTCMinutes()
  if (minute === 15) return 'notes-trash'
  if (minute === 30) return 'maintenance'
  return 'minute'
}