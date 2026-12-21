/** MCP preferences, grants, keys and AI search status contracts. */
export interface McpPreferences {
  writeEnabled: boolean
  trashEnabled: boolean
  /**
   * Whether a key may read tasks at all.
   *
   * Absent reads as on: a payload from an older server, or the demo, predates the switch — and on is the
   * default the column carries, so a reader who has never seen the switch keeps what keys already had.
   */
  todoReadEnabled?: boolean
  emailEnabled?: boolean
  /**
   * The server's own tools the reader has switched off, by the name the server registers them under.
   *
   * Kept as the switched-off set rather than the enabled one so that a tool a later build adds arrives
   * usable: a reader who has switched two tools off has not thereby switched off the fortieth.
   */
  disabledTools: string[]
  updatedAt: number
}

/**
 * One tool the Inkstone MCP server can publish.
 *
 * The settings screen lists these so a reader can switch one off by name; the names are the server's own,
 * because that is what an MCP client asks for and what a switch has to match.
 */
export interface McpServerToolInfo {
  name: string
  title: string
  description: string
}

export interface McpGrant {
  id: string
  clientId: string
  clientName: string
  clientUri: string | null
  scopes: string[]
  createdAt: number
  expiresAt: number | null
}

export interface McpApiKey {
  id: string
  name: string
  scopes: string[]
  createdAt: number
  lastUsedAt: number | null
}

export interface McpAiSearchStatus {
  available: boolean
  enabled: boolean
  model: string
  indexedCount: number
  pendingCount: number
  reason: 'no_ai_binding' | null
}

export interface McpSettingsInfo {
  enabled: boolean
  canManageGlobal: boolean
  endpoint: string
  oauth: true
  preferences: McpPreferences
  /** Every tool this server can publish, so the screen can offer a switch for each. */
  tools: McpServerToolInfo[]
  apiKeys: McpApiKey[]
  aiSearch: McpAiSearchStatus
  grants: McpGrant[]
  privacy: {
    publicEndpoint: false
    perUserIndex: true
    externalClientReceivesSelectedContent: true
  }
}
