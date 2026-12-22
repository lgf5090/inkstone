/** Subscription tracking tool definitions for the assistant. */
import type { ToolDefinition } from './tool-contract'
import { SUBSCRIPTION_OVERVIEW_TOOLS } from './subscription-tools-overview'
import { SUBSCRIPTION_MANAGE_TOOLS } from './subscription-tools-manage'
import { SUBSCRIPTION_ACTION_TOOLS } from './subscription-tools-actions'

export const SUBSCRIPTION_TOOLS: ToolDefinition[] = [
  ...SUBSCRIPTION_OVERVIEW_TOOLS,
  ...SUBSCRIPTION_MANAGE_TOOLS,
  ...SUBSCRIPTION_ACTION_TOOLS,
]

export * from './subscription-tool-support'
