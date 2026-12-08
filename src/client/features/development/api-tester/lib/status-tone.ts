export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral'

/**
 * The one place a status code becomes a colour.
 *
 * Four copies of this table had drifted apart: a 3xx was a warning in three of them and neutral in the
 * fourth, and "no response yet" (`0`) was red in one. Every reader now asks this function, so a status
 * looks the same in the tree, the tab bar, the response panel and the history list.
 */
export function statusTone(status: number | null | undefined): StatusTone {
  if (!status) return 'neutral'
  if (status >= 200 && status < 300) return 'success'
  if (status >= 300 && status < 400) return 'warning'
  if (status >= 400) return 'danger'
  return 'neutral'
}

export const STATUS_TEXT_CLASS: Record<StatusTone, string> = {
  success: 'text-[var(--success)]',
  warning: 'text-[var(--warning)]',
  danger: 'text-[var(--danger)]',
  neutral: 'text-[var(--text-tertiary)]',
}

export const STATUS_BORDER_CLASS: Record<StatusTone, string> = {
  success: 'border-[var(--success)]/40',
  warning: 'border-[var(--warning)]/40',
  danger: 'border-[var(--danger)]/40',
  neutral: 'border-[var(--border-default)]',
}
