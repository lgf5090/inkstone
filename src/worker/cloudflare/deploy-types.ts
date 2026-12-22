/** Cloudflare Workers/Pages deployment constants and input/output types. */
import type { LoadedAccount } from './accounts'

export const DEFAULT_COMPATIBILITY_DATE = '2024-11-01'
export const DEPLOY_TIMEOUT_MS = 120_000
export const MAX_SCRIPT_BYTES = 10 * 1024 * 1024
export const MAX_BATCH_TARGETS = 50
export const MAX_BINDINGS = 100
export const MAX_SECRET_CHARS = 16_384
export const MAX_PAGES_FILES = 500
export const MAX_PAGES_FILE_BYTES = 5 * 1024 * 1024
export const MAX_PAGES_TOTAL_BYTES = 20 * 1024 * 1024
export const RESOURCE_VALUE_RE = /^[\w.@-]{1,200}$/
export const COMPATIBILITY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const ENVIRONMENT_RE = /^[A-Za-z0-9_-]{1,64}$/

export type DeployBindingType = 'kv' | 'd1' | 'r2' | 'ai' | 'durable_object' | 'service' | 'queue'

export interface DeployVar {
  name: string
  value?: string
  secret?: boolean
  keep?: boolean
}

export interface DeployBinding {
  type: DeployBindingType
  name: string
  resourceName?: string
  mode?: 'auto' | 'existing'
  existingId?: string
  className?: string
  scriptName?: string
  service?: string
  environment?: string
  queueName?: string
}

export interface DeployTarget {
  accountId: string
  workerName: string
}

export interface WorkerDeployInput {
  account: LoadedAccount
  name: string
  script?: Uint8Array
  zip?: Uint8Array
  mainModule?: string
  vars: DeployVar[]
  bindings: DeployBinding[]
  compatibilityDate?: string
  isRedeploy: boolean
}

export interface WorkerDeployOutcome {
  url?: string
}

export interface PagesDeployInput {
  account: LoadedAccount
  name: string
  zip: Uint8Array
  vars: DeployVar[]
  bindings: DeployBinding[]
}

export interface WorkerEnv {
  vars: Array<{ name: string; value: string }>
  secrets: string[]
}

export interface EnvSyncSource {
  accountId: string
  workerName: string
}

export interface EnvSyncTargetPreview {
  accountId: string
  workerName: string
  missing: Array<{ name: string; type: 'plain_text' | 'secret_text' }>
  changed: Array<{ name: string; source: string; target: string }>
  error?: string
}

export interface EnvSyncPreview {
  source: WorkerEnv
  previews: EnvSyncTargetPreview[]
}

export interface EnvSyncResult {
  accountId: string
  workerName: string
  success: boolean
  applied: string[]
  error?: string
}

export interface MetadataBinding {
  type: string
  name: string
  [key: string]: unknown
}

export interface ScriptModule {
  name: string
  bytes: Uint8Array
  contentType: string
}

export interface ExistingScript {
  modules: ScriptModule[]
  mainModule: string
  settings: Record<string, unknown>
}
