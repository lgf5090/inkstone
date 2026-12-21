/** Subscription tracking API methods. */
import { request, toQuery } from './api-core'
import type { DispatchSummary, PaymentPatch, SettingsPatch } from './api-core'
import type { BulkAction, ChannelKind, ChannelState, CurrencyCode, LabelEntry, LabelKind, NextReminder, NotifyLogEntry, NotifyLogFilter, ReminderRule, ReminderRuleInput, RenewOptions, ScheduleLogEntry, SubscriptionBundle, SubscriptionDetail, SubscriptionExpiryPage, SubscriptionInput, SubscriptionItem, SubscriptionOverview, SubscriptionSettings } from '@shared/subscriptions/model'

export const subscriptionsApi = {
  /**
   * The subscription app.
   *
   * One bundle call and then per-entity writes: the app is opened rarely and read all at once, while
   * every change afterwards is one row. `bundle()` is the only request that carries the overview with
   * it, because recomputing a year of spending after every edit would make a toggle feel like a reload.
   */
  subscriptions: {
    bundle: () => request<SubscriptionBundle>('/api/subscriptions'),
    overview: () => request<{ overview: SubscriptionOverview }>('/api/subscriptions/overview'),
    expiring: (day: string, limit = 500, cursor?: string, signal?: AbortSignal) =>
      request<SubscriptionExpiryPage>(`/api/subscriptions/expiring${toQuery({ day, limit, cursor })}`, { signal }),
    /**
     * Drop the cached day of exchange rates and read a fresh one.
     *
     * The answer is where the numbers now came from, not the numbers: the dashboard redraws from the
     * bundle it already refetches, and a second copy of those totals here could only ever disagree.
     */
    refreshRates: () =>
      request<{ source: 'feed' | 'approximate', at: number | null }>('/api/subscriptions/rates/refresh', { method: 'POST' }),
    create: (input: SubscriptionInput) =>
      request<SubscriptionDetail>('/api/subscriptions', { method: 'POST', body: input }),
    detail: (id: string) => request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}`),
    update: (id: string, input: SubscriptionInput) =>
      request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}`, { method: 'PUT', body: input }),
    remove: (id: string) =>
      request<{ ok: true }>(`/api/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    trashList: () => request<{ items: SubscriptionItem[] }>('/api/subscriptions/trash'),
    search: (query: string, limit?: number) =>
      request<{ items: SubscriptionItem[] }>(
        `/api/subscriptions/search?q=${encodeURIComponent(query)}${limit ? `&limit=${limit}` : ''}`,
      ),
    restore: (id: string) =>
      request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
    purge: (id: string) =>
      request<{ ok: true }>(`/api/subscriptions/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
    emptyTrash: () => request<{ purged: number }>('/api/subscriptions/trash/empty', { method: 'POST' }),
    toggle: (id: string, isActive: boolean) =>
      request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
        body: { isActive },
      }),
    renew: (id: string, options: RenewOptions) =>
      request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}/renew`, {
        method: 'POST',
        body: options,
      }),
    testNotify: (id: string) =>
      request<{ result: DispatchSummary }>(`/api/subscriptions/${encodeURIComponent(id)}/test-notify`, { method: 'POST' }),
    refund: (id: string, input: { date: string; amount: number; currency: CurrencyCode; note: string }) =>
      request<SubscriptionDetail>(`/api/subscriptions/${encodeURIComponent(id)}/refunds`, { method: 'POST', body: input }),
    updatePayment: (id: string, paymentId: string, patch: PaymentPatch) =>
      request<SubscriptionDetail>(
        `/api/subscriptions/${encodeURIComponent(id)}/payments/${encodeURIComponent(paymentId)}`,
        { method: 'PUT', body: patch },
      ),
    deletePayment: (id: string, paymentId: string) =>
      request<SubscriptionDetail>(
        `/api/subscriptions/${encodeURIComponent(id)}/payments/${encodeURIComponent(paymentId)}`,
        { method: 'DELETE' },
      ),
    replaceRules: (id: string, rules: ReminderRuleInput[]) =>
      request<{ rules: ReminderRule[] }>(`/api/subscriptions/${encodeURIComponent(id)}/reminders`, {
        method: 'PUT',
        body: { rules },
      }),
    addRule: (id: string, rule: ReminderRuleInput) =>
      request<{ rule: ReminderRule }>(`/api/subscriptions/${encodeURIComponent(id)}/reminders`, {
        method: 'POST',
        body: rule,
      }),
    applyPresetRules: (id: string) =>
      request<{ rules: ReminderRule[] }>(`/api/subscriptions/${encodeURIComponent(id)}/reminders`, {
        method: 'POST',
        body: { preset: true },
      }),
    updateRule: (id: string, ruleId: string, patch: ReminderRuleInput) =>
      request<{ rule: ReminderRule }>(
        `/api/subscriptions/${encodeURIComponent(id)}/reminders/${encodeURIComponent(ruleId)}`,
        { method: 'PUT', body: patch },
      ),
    acknowledgeRule: (id: string, ruleId: string) =>
      request<{ rule: ReminderRule }>(
        `/api/subscriptions/${encodeURIComponent(id)}/reminders/${encodeURIComponent(ruleId)}/acknowledge`,
        { method: 'POST' },
      ),
    deleteRule: (id: string, ruleId: string) =>
      request<{ ok: true }>(
        `/api/subscriptions/${encodeURIComponent(id)}/reminders/${encodeURIComponent(ruleId)}`,
        { method: 'DELETE' },
      ),
    nextReminder: (id: string) =>
      request<{ nextReminder: NextReminder | null; allUpcoming: NextReminder[] }>(
        `/api/subscriptions/${encodeURIComponent(id)}/next-reminder`,
      ),
    bulk: (ids: string[], action: BulkAction, category?: string) =>
      request<{ changed: number }>('/api/subscriptions/bulk', { method: 'POST', body: { ids, action, category } }),
    importRows: (rows: Record<string, unknown>[]) =>
      request<{ created: number; skipped: Array<{ row: number; reason: string }> }>(
        '/api/subscriptions/import',
        { method: 'POST', body: { rows } },
      ),
    addLabel: (kind: LabelKind, name: string) =>
      request<{ labels: LabelEntry[] }>(`/api/subscriptions/labels/${kind}`, { method: 'POST', body: { name } }),
    setLabelStyle: (kind: LabelKind, name: string, style: { icon?: string | null; color?: string | null }) =>
      request<{ label: LabelEntry }>(`/api/subscriptions/labels/${kind}/style`, {
        method: 'PUT',
        body: { name, ...style },
      }),
    renameLabel: (kind: LabelKind, name: string, to: string) =>
      request<{ labels: LabelEntry[] }>(`/api/subscriptions/labels/${kind}/rename`, {
        method: 'PUT',
        body: { name, to },
      }),
    removeLabel: (kind: LabelKind, name: string) =>
      request<{ labels: LabelEntry[] }>(
        `/api/subscriptions/labels/${kind}?name=${encodeURIComponent(name)}`,
        { method: 'DELETE' },
      ),
    saveSettings: (patch: SettingsPatch) =>
      request<{ settings: SubscriptionSettings }>('/api/subscriptions/settings', { method: 'PUT', body: patch }),
    saveChannel: (kind: ChannelKind, input: { enabled?: boolean; config: Record<string, unknown>; clearFields?: string[] }) =>
      request<{ channel: ChannelState }>(`/api/subscriptions/channels/${kind}`, { method: 'PUT', body: input }),
    clearChannel: (kind: ChannelKind) =>
      request<{ channels: ChannelState[] }>(`/api/subscriptions/channels/${kind}`, { method: 'DELETE' }),
    testChannel: (kind: ChannelKind) =>
      request<{ result: { success: boolean; channel: ChannelKind; error?: string } }>(
        `/api/subscriptions/channels/${kind}/test`,
        { method: 'POST' },
      ),
    notifyLogs: (filter: NotifyLogFilter = {}) =>
      request<{ logs: NotifyLogEntry[] }>(`/api/subscriptions/logs/notify${toQuery({
        subscriptionId: filter.subscriptionId,
        channel: filter.channel,
        status: filter.status,
        since: filter.since,
        until: filter.until,
        limit: filter.limit,
      })}`),
    scheduleLogs: (limit = 20) =>
      request<{ logs: ScheduleLogEntry[] }>(`/api/subscriptions/logs/schedule${toQuery({ limit })}`),
    rotateInboundToken: () =>
      request<{ token: string; hint: string }>('/api/subscriptions/inbound-token', { method: 'POST' }),
    rotateCalendarToken: () =>
      request<{ token: string; hint: string }>('/api/subscriptions/calendar-token', { method: 'POST' }),
  },
}
