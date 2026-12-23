import type { WebsshEgressConfig, WebsshEgressResolvedRegion, WebsshEgressFailure } from './types-egress'
import type { WebsshSessionEgressInfo, WebsshCloseReason, WebsshSessionStatus } from './types-core'
export interface WebsshHostEgress extends WebsshEgressConfig {
  regionResolved: WebsshEgressResolvedRegion | null
}

export const WEBSSH_AUDIT_EVENT_TYPES = [
  'session_create',
  'ticket_issue',
  'ticket_consumed',
  'ticket_rejected',
  'connect',
  'connect_blocked',
  'connect_error',
  'egress_fallback',
  'egress_test',
  'host_key_new',
  'host_key_changed',
  'host_key_trusted',
  'session_ready',
  'auth_fail',
  'disconnect',
  'session_error',
  'file_list',
  'file_upload',
  'file_download',
  'file_delete',
  'file_rename',
  'dir_create',
  'forward_create',
  'forward_stop',
  'forward_blocked',
  'recording_start',
  'recording_finalize',
  'recording_fail',
  'recording_delete',
  'recording_access',
  'share_create',
  'share_revoke',
  'share_access',
  'retention_fail',
  'process_kill',
  // A model was spent on this account's behalf. Metadata names the feature, the model and the
  // token spend; it never carries the prompt, the transcript or any credential.
  'ai_request',
] as const

export type WebsshAuditEventType = typeof WEBSSH_AUDIT_EVENT_TYPES[number]

export interface WebsshAuditEventView {
  id: string
  eventType: string
  sessionId: string
  hostId: string
  metadata: Record<string, string | number | boolean | null>
  ipHash: string
  createdAt: number
}

export interface WebsshAuditListResponse {
  items: WebsshAuditEventView[]
  total: number
  page: number
  pageSize: number
}

export type WebsshHealthAlertCode =
  | 'session_failures'
  | 'host_key_changed'
  | 'retention_failed'
  | 'ticket_anomaly'

export interface WebsshHealthAlert {
  code: WebsshHealthAlertCode
  severity: 'warning' | 'danger'
  count: number
  lastAt: number | null
}

export interface WebsshHealthReport {
  generatedAt: number
  sessions: { total: number; failed: number; failureRate: number }
  signals: {
    hostKeyChanged: number
    retentionFailed: number
    ticketRejected: number
  }
  alerts: WebsshHealthAlert[]
}

export type WebsshClientFrame =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'ping' }
  | { type: 'host-key-result'; fingerprint: string; accepted: boolean }
  | { type: 'auth-challenge-result'; responses: string[] }
  | { type: 'output-ack'; bytes: number }

export type WebsshServerFrame =
  | { type: 'ready'; cols: number; rows: number; egress?: WebsshSessionEgressInfo }
  | { type: 'output'; data: string; bytes: number }
  | { type: 'exit'; reason: WebsshCloseReason; message?: string; exitCode?: number | null; signal?: string | null }
  | { type: 'error'; code: string; message?: string; egress?: WebsshEgressFailure }
  | { type: 'host-key'; fingerprint: string; keyType: string; trust: 'first-seen' | 'changed'; expectedFingerprint?: string }
  | { type: 'auth-challenge'; name: string; instruction: string; prompts: Array<{ text: string; echo: boolean }> }
  | { type: 'pong' }

export type WebsshAuthMethod = 'password' | 'publickey'

export interface WebsshHostGroup {
  id: string
  parentId: string
  name: string
  color: string
  icon: string
  position: number
  createdAt: number
  updatedAt: number
}

export type WebsshHostIconKind = '' | 'lucide' | 'emoji' | 'image'

export interface WebsshHost {
  id: string
  name: string
  host: string
  port: number
  username: string
  groupId: string
  authMethod: WebsshAuthMethod
  credentialId: string
  keyId: string
  /** Character set of the SSH session; the worker currently only accepts `'utf-8'`. */
  encoding: string
  termType: string
  initialCommand: string
  color: string
  tags: string[]
  notes: string
  favorite: boolean
  pinned: boolean
  sortOrder: number
  provider: string
  iconKind: WebsshHostIconKind
  iconValue: string
  /** Same-origin URL of an uploaded icon; empty when the chosen icon is not an image. */
  iconUrl: string
  egress: WebsshHostEgress
  lastConnectedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface WebsshHostListResponse {
  items: WebsshHost[]
  total: number
  page: number
  pageSize: number
}

export type WebsshHostSort = 'manual' | 'name' | 'recent' | 'created' | 'provider'

export type WebsshHostQuickView = 'all' | 'favorites' | 'pinned' | 'recent'

export type WebsshHostStatusFilter = '' | 'connected' | 'never'

export interface WebsshProvider {
  id: string
  label: string
  color: string
  createdAt: number
  updatedAt: number
}

export interface WebsshProviderCount {
  id: string
  hostCount: number
  connectionCount: number
}

export interface WebsshHostTimeRange {
  from: string
  to: string
}

export interface WebsshHostFilters {
  provider: string
  pinned: boolean
  status: WebsshHostStatusFilter
  connected: WebsshHostTimeRange
  created: WebsshHostTimeRange
}

export interface WebsshHostFolder extends WebsshHostGroup {
  hostCount: number
}

export interface WebsshHostTagCount {
  name: string
  count: number
}

export interface WebsshHostsOverview {
  total: number
  favorites: number
  pinned: number
  /** Hosts with at least one recorded connection. */
  connected: number
  /** Hosts that have never connected. */
  never: number
  folders: WebsshHostFolder[]
  tags: WebsshHostTagCount[]
  providers: WebsshProviderCount[]
}

export type WebsshHostBatchAction = 'move' | 'tag' | 'favorite' | 'unfavorite' | 'delete' | 'provider'

export interface WebsshHostBatchInput {
  action: WebsshHostBatchAction
  ids: string[]
  /** Required for `move`. */
  groupId?: string
  /** Required for `tag`; added to each host's existing tags. */
  tags?: string[]
  /** Required for `provider`. */
  provider?: string
}

export interface WebsshHostBatchResult {
  affected: number
  skipped: number
}

export interface WebsshHostSessionSummary {
  id: string
  status: WebsshSessionStatus
  startedAt: number
  connectedAt: number | null
  endedAt: number | null
  closeReason: string
  errorCode: string
  recordingId: string
}

export type WebsshHostExportFormat = 'ssh-config' | 'csv'

export interface WebsshCredential {
  id: string
  label: string
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
  hostCount: number
}

export interface WebsshKey {
  id: string
  label: string
  algorithm: string
  publicKey: string
  fingerprint: string
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
  hostCount: number
}

export type WebsshHostKeyState = 'untrusted' | 'trusted' | 'changed' | 'revoked'

export interface WebsshHostKey {
  algorithm: string
  fingerprint: string
  firstSeenAt: number
  lastSeenAt: number
  trustedAt: number | null
  revokedAt: number | null
}

export interface WebsshHostKeyCheck {
  state: WebsshHostKeyState
  algorithm: string
  fingerprint: string
  trustedFingerprint: string | null
}

export interface WebsshHostPreflight {
  hostId: string
  host: string
  port: number
  username: string
  authMethod: WebsshAuthMethod
  ready: boolean
  issues: string[]
  credentialLabel: string | null
  keyLabel: string | null
  hostKey: WebsshHostKeyCheck | null
}

export interface WebsshCastHeader {
  version: 2
  width: number
  height: number
  timestamp: number
  env?: Record<string, string>
}

export type WebsshCastEvent =
  | [number, 'o', string]
  | [number, 'r', string]

export type WebsshRecordingStatus = 'recording' | 'finalizing' | 'ready' | 'failed' | 'deleted'

export interface WebsshRecordingView {
  id: string
  sessionId: string
  hostId: string
  format: 'cast'
  status: WebsshRecordingStatus
  sizeBytes: number
  durationMs: number
  cols: number
  rows: number
  createdAt: number
  finalizedAt: number | null
  expiresAt: number
}

export interface WebsshRecordingListItem extends WebsshRecordingView {
  hostName: string
}

export interface WebsshRecordingListResponse {
  items: WebsshRecordingListItem[]
  total: number
  page: number
  pageSize: number
}

export interface WebsshRecordingFrames {
  recordingId: string
  sessionId: string
  offset: number
  startOffset: number
  nextOffset: number
  totalSize: number
  complete: boolean
  header?: WebsshCastHeader
  frames: WebsshCastEvent[]
}

export interface WebsshRecordingSettingsView {
  recording: {
    enabled: boolean
    retentionDays: number
  }
  hostKeys: {
    /** First-seen host keys are trusted without a prompt when true (the default). */
    autoTrustFirst: boolean
  }
}

export interface WebsshShareView {
  slug: string
  recordingId: string
  title: string
  url: string
  hasPassword: boolean
  expiresAt: number
  maxViews: number
  views: number
  isEnabled: boolean
  createdAt: number
  lastViewedAt: number | null
}

export interface WebsshPublicShareRecording {
  format: 'cast'
  sizeBytes: number
  durationMs: number
  cols: number
  rows: number
  createdAt: number
  finalizedAt: number | null
}

export interface WebsshPublicShareView {
  share: {
    slug: string
    title: string
    createdAt: number
    expiresAt: number
    maxViews: number
    views: number
  }
  recording: WebsshPublicShareRecording
}

export interface WebsshPublicShareFrames {
  offset: number
  startOffset: number
  nextOffset: number
  totalSize: number
  complete: boolean
  header?: WebsshCastHeader
  frames: WebsshCastEvent[]
}
