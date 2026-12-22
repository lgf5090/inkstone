import type { EmailDeliveryEvent, EmailDeliveryMetrics } from '@shared/email/model'

export type EmailDeliveryErrorCategory = 'rate_limited' | 'timeout' | 'rejected' | 'unconfirmed' | 'provider' | 'storage' | 'cancelled'

export function deliveryErrorCategory(status: string, error: string | null): EmailDeliveryErrorCategory | null {
  if (status === 'sent' || status === 'pending') return null
  if (status === 'cancelled') return 'cancelled'
  if (!error) return status === 'unknown' ? 'unconfirmed' : null
  const text = error.toLowerCase()
  if (text.includes('rate') || text.includes('429') || text.includes('too many')) return 'rate_limited'
  if (text.includes('timeout') || text.includes('timed out')) return 'timeout'
  if (text.includes('storage') || text.includes('r2') || text.includes('could not be stored')) return 'storage'
  if (text.includes('reject') || text.includes('invalid') || text.includes('400') || text.includes('422')) return 'rejected'
  return status === 'unknown' ? 'unconfirmed' : 'provider'
}

export function deliveryEventFromRow(row: {
  status: string
  error_category: string | null
  provider_message_id: string | null
  attempt: number
  operation_id: string | null
  created_at: number
}): EmailDeliveryEvent {
  return {
    status: row.status,
    errorCategory: row.error_category,
    providerMessageId: row.provider_message_id,
    attempt: row.attempt,
    operationId: row.operation_id,
    at: new Date(row.created_at).toISOString(),
  }
}

export function emptyDeliveryMetrics(): EmailDeliveryMetrics {
  return { statuses: {}, errorCategories: {} }
}