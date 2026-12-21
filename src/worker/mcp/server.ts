import { McpServer } from '@modelcontextprotocol/server'
import { type McpWriteContext } from './writes'
import { INSTRUCTIONS, NOTHING_DISABLED, registerDatabaseTools, registerPromptOptimizerTools, scopedServer } from './server-support'
import { registerNoteTools } from './note-tools'
import { registerTodoTools } from './todo-tools'
import { registerRssTools } from './rss-tools'
import { registerEmailTools } from './email-tools'
import type { InkstoneMcpServerOptions } from './server-support'
export type { McpAuthProps, InkstoneMcpServerOptions } from './server-support'
export { mcpServerToolCatalog } from './server-support'
export function createInkstoneMcpServer(options: InkstoneMcpServerOptions): McpServer {
  const mcp = new McpServer(
    { name: 'Inkstone Knowledge Base', version: '1.0.0' },
    { instructions: INSTRUCTIONS },
  )
  const server = scopedServer(mcp, options.disabledTools ?? NOTHING_DISABLED, options.toolCatalog)
  const writes: McpWriteContext = {
    env: options.env,
    userId: options.auth.userId,
    ftsEnabled: options.ftsEnabled,
    executionCtx: options.executionCtx,
  }
  const library = { ...writes, origin: options.origin }


  registerNoteTools(server, options, writes, library)
  registerTodoTools(server, options)
  registerRssTools(server, options)
  registerEmailTools(server, options)
  registerDatabaseTools(server, options)
  registerPromptOptimizerTools(server, options)
  return mcp
}

