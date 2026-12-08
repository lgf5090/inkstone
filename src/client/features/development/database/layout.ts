import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_KEY = 'inkstone.development.database.layout'

export interface StudioLayout {
  sidebarWidth: number
  sidebarCollapsed: boolean
  activeConnectionId: string
  draft: string
}

export const DRAFT_MAX_CHARS = 20_000

export const STUDIO_SIDEBAR_WIDTH = {
  min: 170,
  max: 420,
  default: 240,
  collapsed: 48,
} as const

export function loadStudioLayout(): Partial<StudioLayout> {
  const parsed = readJsonPreference<Partial<StudioLayout>>(STORAGE_KEY, {})
  const width = typeof parsed.sidebarWidth === 'number' && Number.isFinite(parsed.sidebarWidth)
    ? Math.min(STUDIO_SIDEBAR_WIDTH.max, Math.max(STUDIO_SIDEBAR_WIDTH.min, Math.round(parsed.sidebarWidth)))
    : undefined
  return {
    ...(width !== undefined ? { sidebarWidth: width } : {}),
    ...(typeof parsed.sidebarCollapsed === 'boolean' ? { sidebarCollapsed: parsed.sidebarCollapsed } : {}),
    ...(typeof parsed.activeConnectionId === 'string' ? { activeConnectionId: parsed.activeConnectionId } : {}),
    ...(typeof parsed.draft === 'string' ? { draft: parsed.draft.slice(0, DRAFT_MAX_CHARS) } : {}),
  }
}

export function saveStudioLayout(layout: Partial<StudioLayout>): void {
  writeJsonPreference(STORAGE_KEY, { ...loadStudioLayout(), ...layout })
}
