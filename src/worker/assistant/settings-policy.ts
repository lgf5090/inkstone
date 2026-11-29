import { normalizeAssistantSettings, type AssistantSettings } from '@shared/assistant'

export const PRESERVED_IMPORT_SETTINGS = [
  'activeModelId', 'limits', 'offlineMode',
  'toolModes', 'toolGrants', 'toolSettings', 'autoApproveWrites',
  'logRequestBodies', 'logRetentionDays', 'logMaxRows', 'logCleanupStatus',
  'revealKeysAlways', 'fetchExternalImages', 'llmDebug', 'noteScope',
] as const

export function mergeImportedSettings(current: AssistantSettings, imported: Record<string, unknown>): AssistantSettings {
  const candidate = normalizeAssistantSettings({ ...current, ...imported })
  return {
    ...candidate,
    activeModelId: current.activeModelId,
    limits: current.limits,
    offlineMode: current.offlineMode,
    toolModes: current.toolModes,
    toolGrants: current.toolGrants,
    toolSettings: current.toolSettings,
    logRequestBodies: current.logRequestBodies,
    logRetentionDays: current.logRetentionDays,
    logMaxRows: current.logMaxRows,
    logCleanupStatus: current.logCleanupStatus,
    revealKeysAlways: current.revealKeysAlways,
    fetchExternalImages: current.fetchExternalImages,
    llmDebug: current.llmDebug,
    noteScope: current.noteScope,
  }
}
