/** Task, list, tag and habit tool definitions for the assistant. */
import type { ToolDefinition } from './tool-contract'
import { TASK_CORE_TOOLS } from './task-tools-core'
import { TASK_LIST_TOOLS } from './task-tools-lists'
import { TASK_TRACKING_TOOLS } from './task-tools-tracking'

export const TASK_TOOLS: ToolDefinition[] = [
  ...TASK_CORE_TOOLS,
  ...TASK_LIST_TOOLS,
  ...TASK_TRACKING_TOOLS,
]
export * from './task-tools-support'