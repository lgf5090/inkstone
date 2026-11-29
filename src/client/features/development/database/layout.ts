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
  return {
    ...(typeof parsed.sidebarWidth === 'number' ? { sidebarWidth: parsed.sidebarWidth } : {}),
    ...(typeof parsed.sidebarCollapsed === 'boolean' ? { sidebarCollapsed: parsed.sidebarCollapsed } : {}),
    ...(typeof parsed.activeConnectionId === 'string' ? { activeConnectionId: parsed.activeConnectionId } : {}),
    ...(typeof parsed.draft === 'string' ? { draft: parsed.draft.slice(0, DRAFT_MAX_CHARS) } : {}),
  }
}

export function saveStudioLayout(layout: Partial<StudioLayout>): void {
  writeJsonPreference(STORAGE_KEY, { ...loadStudioLayout(), ...layout })
}
