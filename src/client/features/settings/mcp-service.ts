/**
 * The switches, grants, keys and search index the MCP page edits.
 *
 * Keys are minted once and never read back, so this module is the page's only handle on them: the
 * token in a create answer is shown and then gone.
 */
import { api } from '../../lib/api'

export const mcpService = api.mcp
