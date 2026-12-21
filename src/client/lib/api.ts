/** Public API client entry composed from per-domain endpoint modules. */
export { CLIENT_ID, clearBlogSettingsCache, ApiError, routeApiError, request } from './api-core'
export type { TaskListEntry, RequestOptions, DispatchSummary, PaymentPatch, SettingsPatch, PresenceStatus, TodoFeedInfo, SessionImportSummary, PushConfig, PushSubscriptionRow, PushSubscriptionPayload, LogQuery, EmailScheduledSendPage, TodoCsvImportSlice, TodoCsvImportResult, TodoJsonImportResult } from './api-core'
import { accountApi } from './api-account'
import { blogApi } from './api-blog'
import { notesApi } from './api-notes'
import { workspaceApi } from './api-workspace'
import { integrationsApi } from './api-integrations'
import { emailApi } from './api-email'
import { todosApi } from './api-todos'
import { assistantApi } from './api-assistant'
import { subscriptionsApi } from './api-subscriptions'

export const api = {
  ...accountApi,
  ...blogApi,
  ...notesApi,
  ...workspaceApi,
  ...integrationsApi,
  ...emailApi,
  ...todosApi,
  ...assistantApi,
  ...subscriptionsApi,
}
