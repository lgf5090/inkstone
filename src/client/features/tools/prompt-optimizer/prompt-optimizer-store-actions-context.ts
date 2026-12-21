import type { Workspace } from '@shared/tools/prompt-optimizer/types'
import type { WorkspaceDraft } from './prompt-optimizer-store-support'
import type { PromptOptimizerState } from './store'

/** Store writer exposed to prompt optimizer action factories. */
export type PromptOptimizerSet = (partial: Partial<PromptOptimizerState> | ((state: PromptOptimizerState) => Partial<PromptOptimizerState>)) => void
/** Store reader exposed to prompt optimizer action factories. */
export type PromptOptimizerGet = () => PromptOptimizerState
/** Shared action context carrying draft persistence into domain factories. */
export interface PromptOptimizerActionContext {
  set: PromptOptimizerSet
  get: PromptOptimizerGet
  patchDraft: (workspace: Workspace, patch: Partial<WorkspaceDraft>) => void
  flushPersist: (workspace: Workspace) => void
  schedulePersist: (workspace: Workspace, rev: number, state: Record<string, unknown>) => void
}
