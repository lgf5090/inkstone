/** Editable assistant draft shape shared by the projects screen and its editor. */
import type { AssistantCustomParam, Project, ProjectMcpMode } from '@shared/assistant'

export interface Draft {
  id: string | null
  name: string
  description: string
  icon: string
  instructions: string
  group: string
  noteScope: string[]
  excludeScope: string[]
  noteIds: string[]
  modelId: string | null
  tools: string[]
  toolsLimited: boolean
  toolOverrides: Record<string, string>
  skillIds: string[]
  temperature: number | null
  topP: number | null
  maxOutputTokens: number | null
  stream: boolean
  maxToolRounds: number | null
  keepRecentMessages: number | null
  contextCustom: boolean
  autoCompactMode: Project['autoCompactMode']
  autoCompactTokens: number
  autoCompactRatio: number
  customParams: AssistantCustomParam[]
  mcpMode: ProjectMcpMode
  mcpServerIds: string[]
  knowledgeBaseIds: string[]
  focusSync: boolean
  timeAware: boolean
  readProjectInstructions: boolean
}