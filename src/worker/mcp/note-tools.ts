/** MCP note, folder, tag, attachment and share tool registrations. */
import { McpServer } from '@modelcontextprotocol/server'

import { type McpWriteContext } from './writes'

import type { InkstoneMcpServerOptions } from './server-support'
import type { LibraryContext } from './mcp-library-types'

import { registerNoteRetrievalTools } from './note-tools-retrieval'
import { registerNoteWriteTools } from './note-tools-notes'
import { registerNoteOrganizeTools } from './note-tools-organize'
import { registerNoteExtraTools } from './note-tools-extras'

export function registerNoteTools(server: McpServer, options: InkstoneMcpServerOptions, writes: McpWriteContext, library: LibraryContext): void {
  registerNoteRetrievalTools(server, options)
  registerNoteWriteTools(server, options, writes, library)
  registerNoteOrganizeTools(server, options, library)
  registerNoteExtraTools(server, options, library)
}
