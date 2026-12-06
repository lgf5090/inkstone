/**
 * The security/diagnostics door to `/api/cloudflare/security`.
 */
import { cfRequest } from './client'

export interface UrlScanSummary {
  uuid: string
  url: string
  time: string
  visibility: string
  malicious: boolean
  requests: number
  countries: number
  ips: number
  resultUrl: string
}

export interface CreatedUrlScan {
  uuid: string
  url: string
  resultUrl: string
  message: string
}

export interface UrlScanResult {
  uuid: string
  url: string
  status: string
  malicious: boolean
  requests: number
  countries: number
  ips: number
  dataLength: number
  consoleLines: string[]
  resourceUrls: string[]
}

export interface TraceStep {
  name: string
  type: string
  action: string
  description: string
  expression: string
  matched: boolean
  depth: number
}

export interface RequestTrace {
  statusCode: number | null
  steps: TraceStep[]
}

export interface RegistrarDomain {
  name: string
  currentRegistrar: string
  expiresAt: string
  locked: boolean
  available: boolean
  canRegister: boolean
  supportedTld: boolean
  registryStatuses: string
}

export interface SecurityInsight {
  id: string
  subject: string
  severity: string
  status: string
  issueClass: string
  since: string
  timestamp: string
  resolveLink: string
  dismissed: boolean
}

export interface ManagedHeader {
  id: string
  enabled: boolean
  hasConflict: boolean
  conflictsWith: string[]
}

export interface ManagedHeaders {
  request: ManagedHeader[]
  response: ManagedHeader[]
}

export interface BotManagementSettings {
  fightMode: boolean
  enableJs: boolean
  crawlerProtection: string
  contentBotsProtection: string
  optimizeWordpress: boolean
  usingLatestModel: boolean
}

export interface AnalyticsRow {
  label: string
  requests: number
}

const BASE = '/security'

export const securityToolsApi = {
  scans: (accountId: string, query = '') =>
    cfRequest<{ scans: UrlScanSummary[] }>(
      `${BASE}/${encodeURIComponent(accountId)}/scanner/scans${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`,
    ),
  createScan: (accountId: string, url: string) =>
    cfRequest<CreatedUrlScan>(`${BASE}/${encodeURIComponent(accountId)}/scanner/scans`, {
      method: 'POST',
      body: { url },
    }),
  scan: (accountId: string, scanId: string) =>
    cfRequest<UrlScanResult>(
      `${BASE}/${encodeURIComponent(accountId)}/scanner/scans/${encodeURIComponent(scanId)}`,
    ),

  trace: (accountId: string, url: string, method: string) =>
    cfRequest<RequestTrace>(`${BASE}/${encodeURIComponent(accountId)}/tracer/trace`, {
      method: 'POST',
      body: { url, method },
    }),

  registrarDomains: (accountId: string) =>
    cfRequest<{ domains: RegistrarDomain[] }>(`${BASE}/${encodeURIComponent(accountId)}/registrar/domains`),
  updateRegistrarDomain: (accountId: string, domain: string, input: { autoRenew?: boolean; locked?: boolean }) =>
    cfRequest<{ saved: true }>(
      `${BASE}/${encodeURIComponent(accountId)}/registrar/domains/${encodeURIComponent(domain)}`,
      { method: 'PUT', body: input },
    ),

  insights: (accountId: string) =>
    cfRequest<{ insights: SecurityInsight[] }>(
      `${BASE}/${encodeURIComponent(accountId)}/security-center/insights`,
    ),
  dismissInsight: (accountId: string, issueId: string) =>
    cfRequest<{ dismissed: true }>(
      `${BASE}/${encodeURIComponent(accountId)}/security-center/insights/${encodeURIComponent(issueId)}/dismiss`,
      { method: 'PUT' },
    ),

  managedHeaders: (accountId: string, zoneId: string) =>
    cfRequest<ManagedHeaders>(
      `${BASE}/${encodeURIComponent(accountId)}/zones/${encodeURIComponent(zoneId)}/managed-headers`,
    ),
  updateManagedHeaders: (
    accountId: string,
    zoneId: string,
    input: { request?: Array<{ id: string; enabled: boolean }>; response?: Array<{ id: string; enabled: boolean }> },
  ) => cfRequest<ManagedHeaders>(
    `${BASE}/${encodeURIComponent(accountId)}/zones/${encodeURIComponent(zoneId)}/managed-headers`,
    { method: 'PUT', body: input },
  ),

  botManagement: (accountId: string, zoneId: string) =>
    cfRequest<BotManagementSettings>(
      `${BASE}/${encodeURIComponent(accountId)}/zones/${encodeURIComponent(zoneId)}/bot-management`,
    ),
  updateBotManagement: (
    accountId: string,
    zoneId: string,
    input: { fightMode?: boolean; enableJs?: boolean; crawlerProtection?: 'enabled' | 'disabled' },
  ) => cfRequest<BotManagementSettings>(
    `${BASE}/${encodeURIComponent(accountId)}/zones/${encodeURIComponent(zoneId)}/bot-management`,
    { method: 'PUT', body: input },
  ),

  analytics: (accountId: string, zoneId: string, dimension: string, hours: number) =>
    cfRequest<{ dimension: string; rows: AnalyticsRow[] }>(
      `${BASE}/${encodeURIComponent(accountId)}/zones/${encodeURIComponent(zoneId)}/analytics?dimension=${encodeURIComponent(dimension)}&hours=${hours}`,
    ),
}
