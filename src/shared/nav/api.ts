import type {
  NavBackupConfig,
  NavBootstrap,
  NavCategory,
  NavCheckResult,
  NavLink,
  NavSettings,
  NavWebdavSettings,
} from './model'

export type NavApiTokenScope = 'read' | 'read_write'

export interface NavApiToken {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
  scope: NavApiTokenScope
  expiresAt: number | null
}

export interface NavApiTokenCreated {
  token: string
  tokenInfo: NavApiToken
}

export interface NavApiErrorBody {
  error: { code: string; message: string }
}

export interface NavCategoryResponse {
  category: NavCategory
}

export interface NavLinkResponse {
  link: NavLink
}

export interface NavLinkDuplicateResponse {
  link: { id: string; title: string; url: string } | null
}

export interface NavIconsResponse {
  icon: { id: string; url: string; width: number | null; height: number | null }
}

export interface NavFaviconResponse {
  icon: string | null
}

export interface NavCheckResponse {
  results: NavCheckResult[]
}

export interface NavMetadataResponse {
  title: string
  description: string
  icon: string | null
}

export interface NavAiModel {
  id: string
  label: string
  providerLabel: string
  available: boolean
}

export interface NavAiModelsResponse {
  models: NavAiModel[]
  selected: string
  available: boolean
  reason: string | null
}

export interface NavAiSuggestResponse {
  description: string
  categoryId: string | null
}

export interface NavImportResponse {
  imported: number
  skipped: number
  /** Entries whose folder existed in neither the account nor the file; they landed in the reserved one. */
  remapped: number
}

export interface NavRestoreResponse {
  restoredLinks: number
  restoredCategories: number
  restoredVisits: number
  unlockedCategoryNames: string[]
}

export interface NavSettingsResponse {
  display: NavSettings['display']
  search: NavSettings['search']
  ai: NavSettings['ai']
  webdav: NavWebdavSettings
}

export interface NavWebdavTestResponse {
  ok: boolean
  status?: number
  error?: string
}

export interface NavWebdavBackupResponse {
  ok: boolean
  filename: string
  verified: boolean
}

export interface NavWebdavBackupVersion {
  filename: string
  createdAt: number
}

export interface NavWebdavBackupsResponse {
  versions: NavWebdavBackupVersion[]
}

export type NavBackupConfigResponse = NavBackupConfig

export type NavBootstrapResponse = NavBootstrap
