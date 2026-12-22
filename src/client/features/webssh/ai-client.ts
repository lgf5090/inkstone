/**
 * The WebSSH AI calls, kept apart from `api.ts` so the terminal, SFTP and audit panels can import
 * only the surface they use.
 *
 * Every call is an explicit press. The shapes come from `@shared/webssh/ai`, which is also what the
 * worker validates, so a renamed field fails the type check on both sides rather than at runtime.
 */

import type {
  WebsshAiAuditSummaryRequest,
  WebsshAiAuditSummaryResult,
  WebsshAiCommandRequest,
  WebsshAiCommandResult,
  WebsshAiConfig,
  WebsshAiDiagnoseRequest,
  WebsshAiDiagnoseResult,
  WebsshAiFileRequest,
  WebsshAiFileResult,
  WebsshAiHandoffView,
  WebsshAiRecordingSearchRequest,
  WebsshAiRecordingSearchResult,
  WebsshAiRiskRequest,
  WebsshAiRiskResult,
  WebsshAiSummaryRequest,
  WebsshAiSummaryResult,
} from '@shared/webssh/ai'
import { request } from '../../lib/api'

export const websshAiApi = {
  config: async (signal?: AbortSignal) =>
    await request<WebsshAiConfig>('/api/webssh/ai/config', { signal }),

  command: async (body: WebsshAiCommandRequest, signal?: AbortSignal) =>
    await request<WebsshAiCommandResult>('/api/webssh/ai/command', { method: 'POST', body, signal }),

  diagnose: async (body: WebsshAiDiagnoseRequest, signal?: AbortSignal) =>
    await request<WebsshAiDiagnoseResult>('/api/webssh/ai/diagnose', { method: 'POST', body, signal }),

  risk: async (body: WebsshAiRiskRequest, signal?: AbortSignal) =>
    await request<WebsshAiRiskResult>('/api/webssh/ai/risk', { method: 'POST', body, signal }),

  summary: async (body: WebsshAiSummaryRequest, signal?: AbortSignal) =>
    await request<WebsshAiSummaryResult>('/api/webssh/ai/summary', { method: 'POST', body, signal }),

  handoff: async (hostId: string, signal?: AbortSignal) =>
    (await request<{ handoff: WebsshAiHandoffView | null }>(
      `/api/webssh/ai/handoff?hostId=${encodeURIComponent(hostId)}`,
      { signal },
    )).handoff,

  file: async (body: WebsshAiFileRequest) =>
    await request<WebsshAiFileResult>('/api/webssh/ai/file', { method: 'POST', body }),

  recordingSearch: async (body: WebsshAiRecordingSearchRequest) =>
    await request<WebsshAiRecordingSearchResult>('/api/webssh/ai/recording-search', { method: 'POST', body }),

  auditSummary: async (body: WebsshAiAuditSummaryRequest = {}) =>
    await request<WebsshAiAuditSummaryResult>('/api/webssh/ai/audit-summary', { method: 'POST', body }),
}
