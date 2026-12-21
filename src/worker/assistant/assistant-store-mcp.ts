
import type { McpOAuthSecrets, McpOAuthStatus } from './mcp-oauth'
import { MAX_MCP_DESCRIPTION_CHARS, MAX_MCP_TOOL_OVERRIDES, MAX_MCP_LABEL_CHARS, MAX_MCP_TOOL_NAME_CHARS, type AssistantMcpServer, type AssistantMcpToolMode, type AssistantMcpTransport } from '@shared/assistant'
import { newId } from '../lib/id'
import { decryptAssistantKey, decryptMcpOAuth, encryptAssistantKey, encryptMcpOAuth } from '../lib/crypto'
import { MCP_OAUTH_COLUMNS, clampTimeout, normaliseMcpOAuthSecrets, parseMcpHeaderBlob, parseMcpOAuthMeta, toMcpServer } from './assistant-store-messages'
import { unreadableStoredCredential } from './assistant-store-task-contracts'
import type { McpServerRow } from './assistant-store-messages'
import { AssistantStoreChat } from './assistant-store-chat'
export abstract class AssistantStoreMcp extends AssistantStoreChat {

  // ------------------------------------------------------------ external MCP servers

  /**
   * The reader's own third-party MCP servers.
   *
   * `hasKey` is computed the same way a provider's is — from the ciphertext's length — because the token
   * itself must never be selected, let alone returned by a route: the settings screen has to show whether
   * one is stored without ever carrying it back to the browser.
   */
  async listMcpServers(): Promise<AssistantMcpServer[]> {
    const rows = await this.rows<McpServerRow>(
      `SELECT id, label, url, description, transport, timeout_seconds, length(header_ciphertext) > 0 AS has_key, oauth_meta, enabled, tool_mode, tool_modes, created_at, updated_at
         FROM chat_mcp_servers WHERE user_id = ?1 ORDER BY created_at`,
      this.userId,
    )
    return rows.map(toMcpServer)
  }

  async mcpServerRecord(id: string): Promise<{ row: AssistantMcpServer, headers: Record<string, string>, ciphertext: string } | null> {
    const r = await this.one<McpServerRow & { header_ciphertext: string | null }>(
      `SELECT id, label, url, description, transport, timeout_seconds, header_ciphertext, length(header_ciphertext) > 0 AS has_key, oauth_meta, enabled, tool_mode, tool_modes, created_at, updated_at
         FROM chat_mcp_servers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    if (!r) return null
    const ciphertext = r.header_ciphertext ?? ''
    let plaintext = ''
    if (ciphertext) {
      plaintext = await decryptAssistantKey(this.env, this.userId, ciphertext) ?? ''
      if (!plaintext) throw unreadableStoredCredential()
    }
    return { row: toMcpServer(r), ciphertext, headers: parseMcpHeaderBlob(plaintext) }
  }

  /**
   * The stored authorization of one server, both halves.
   *
   * The plain half says what was discovered and whether a token is there; the vaulted half is the token and
   * the client's own credentials. They are read together because nothing that wants one can act on the other:
   * refreshing needs the endpoint *and* the refresh token, and a call needs the token *and* the expiry that
   * says whether to fetch a new one first.
   */
  async mcpAuthorization(id: string): Promise<{ status: McpOAuthStatus, secrets: McpOAuthSecrets } | null> {
    const r = await this.one<{ oauth_ciphertext: string | null, oauth_meta: string | null }>(
      `SELECT ${MCP_OAUTH_COLUMNS} FROM chat_mcp_servers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    const status = r ? parseMcpOAuthMeta(r.oauth_meta) : null
    if (!status) return null
    const ciphertext = r?.oauth_ciphertext ?? ''
    const secrets = ciphertext ? await decryptMcpOAuth<McpOAuthSecrets>(this.env, id, ciphertext) : null
    return { status, secrets: normaliseMcpOAuthSecrets(secrets) }
  }

  /**
   * Save what an authorization round trip produced.
   *
   * Writing the two halves together is deliberate: a status that claims a token exists while the vault holds
   * none would show the reader an authorized server that every call then refuses.
   */
  async setMcpAuthorization(id: string, status: McpOAuthStatus, secrets: McpOAuthSecrets): Promise<void> {
    // The blob is kept while there is anything worth vaulting: a token, a round trip in flight, or a client
    // registration. Writing it away on a bare logout would drop the client id too, and the next Authorize
    // press would register a second client while the first one lived on at the issuer with nothing left to
    // withdraw it.
    const ciphertext = secrets.tokens || secrets.pending || secrets.clientId
      ? await encryptMcpOAuth(this.env, id, secrets)
      : ''
    await this.write(
      `UPDATE chat_mcp_servers SET oauth_ciphertext = ?2, oauth_meta = ?3, updated_at = ?4
         WHERE user_id = ?1 AND id = ?5`,
      ciphertext, JSON.stringify(status), Date.now(), id,
    )
  }

  /**
   * Take the token away, and leave the client registration where it is.
   *
   * This is the reader logging out. The registration at the issuer is a separate thing they did — and a
   * separate thing they may still want to undo — so it stays until they say otherwise. The row keeps its
   * client id and endpoints, which is what lets the next Authorize press reuse the same client instead of
   * registering another.
   */
  async revokeMcpTokens(id: string): Promise<void> {
    const found = await this.mcpAuthorization(id)
    if (!found) return
    const { status, secrets } = found
    await this.setMcpAuthorization(id, { ...status, authorized: false, expiresAt: 0 }, {
      ...secrets, tokens: null, pending: null,
    })
  }

  /** Take the whole authorization away, client registration included: what the reader means by "uninstall". */
  async forgetMcpClient(id: string): Promise<void> {
    await this.write(
      `UPDATE chat_mcp_servers SET oauth_ciphertext = '', oauth_meta = '{}', updated_at = ?2
         WHERE user_id = ?1 AND id = ?3`,
      Date.now(), id,
    )
  }

  async createMcpServer(input: {
    label: string
    url: string
    description?: string
    transport?: AssistantMcpTransport
    timeoutSeconds?: number
    headers?: Record<string, string> | null
    toolMode?: AssistantMcpToolMode
    enabled?: boolean
  }): Promise<AssistantMcpServer> {
    const id = newId()
    const at = Date.now()
    const headers = input.headers ?? {}
    const ciphertext = Object.keys(headers).length ? await encryptAssistantKey(this.env, this.userId, JSON.stringify(headers)) : ''
    const label = input.label.slice(0, MAX_MCP_LABEL_CHARS)
    const description = (input.description ?? '').slice(0, MAX_MCP_DESCRIPTION_CHARS)
    const transport = input.transport ?? 'streamableHttp'
    const timeoutSeconds = clampTimeout(input.timeoutSeconds)
    await this.write(
      `INSERT INTO chat_mcp_servers (id, user_id, label, url, description, transport, timeout_seconds, header_ciphertext, enabled, tool_mode, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?11, ?9, ?10, ?10)`,
      id, label, input.url, description, transport, timeoutSeconds, ciphertext, input.toolMode ?? 'ask', at, input.enabled === false ? 0 : 1,
    )
    return {
      id, label, url: input.url, description, transport, timeoutSeconds,
      enabled: input.enabled !== false, toolMode: input.toolMode ?? 'ask', toolModes: {},
      hasKey: Boolean(ciphertext), authorization: null, createdAt: at, updatedAt: at,
    }
  }

  async updateMcpServer(
    id: string,
    patch: {
      label?: string
      url?: string
      description?: string
      transport?: AssistantMcpTransport
      timeoutSeconds?: number
      headers?: Record<string, string> | null
      enabled?: boolean
      toolMode?: AssistantMcpToolMode
      toolModes?: Record<string, AssistantMcpToolMode>
    },
  ): Promise<AssistantMcpServer | null> {
    const existing = await this.mcpServerRecord(id)
    if (!existing) return null
    const at = Date.now()
    // An untouched header box means keep what is stored rather than clear it, and an empty one clears:
    // the form cannot send back values it was never given.
    let ciphertext = existing.ciphertext
    if (patch.headers === null) ciphertext = ''
    else if (patch.headers && Object.keys(patch.headers).length) {
      ciphertext = await encryptAssistantKey(this.env, this.userId, JSON.stringify(patch.headers))
    }
    // The exceptions are stored trimmed, de-duplicated by name and capped: they are written from a row of
    // switches, and a map that grew with every press would eventually cost more than the listing it filters.
    const toolModes = patch.toolModes === undefined
      ? existing.row.toolModes
      : Object.fromEntries(Object.entries(patch.toolModes)
        .map(([name, mode]) => [name.trim().slice(0, MAX_MCP_TOOL_NAME_CHARS), mode] as const)
        .filter(([name]) => Boolean(name))
        .slice(0, MAX_MCP_TOOL_OVERRIDES))
    // A token is minted for one resource. Retyping the address of the server therefore takes the
    // authorization with it, rather than leaving a bearer from the old issuer to be offered to the new one.
    const urlChanged = patch.url !== undefined && patch.url !== existing.row.url
    await this.write(
      `UPDATE chat_mcp_servers
          SET label = ?2, url = ?3, description = ?4, transport = ?5, timeout_seconds = ?6, header_ciphertext = ?7,
              enabled = ?8, tool_mode = ?9, tool_modes = ?10, updated_at = ?11,
              oauth_ciphertext = CASE WHEN ?12 THEN '' ELSE oauth_ciphertext END,
              oauth_meta = CASE WHEN ?12 THEN '{}' ELSE oauth_meta END
        WHERE user_id = ?1 AND id = ?13`,
      (patch.label ?? existing.row.label).slice(0, MAX_MCP_LABEL_CHARS),
      patch.url ?? existing.row.url,
      (patch.description ?? existing.row.description).slice(0, MAX_MCP_DESCRIPTION_CHARS),
      patch.transport ?? existing.row.transport,
      clampTimeout(patch.timeoutSeconds ?? existing.row.timeoutSeconds),
      ciphertext,
      patch.enabled === undefined ? (existing.row.enabled ? 1 : 0) : patch.enabled ? 1 : 0,
      patch.toolMode ?? existing.row.toolMode,
      JSON.stringify(toolModes),
      at,
      urlChanged ? 1 : 0,
      id,
    )
    const reread = await this.one<McpServerRow>(
      `SELECT id, label, url, description, transport, timeout_seconds, length(header_ciphertext) > 0 AS has_key, oauth_meta, enabled, tool_mode, tool_modes, created_at, updated_at
         FROM chat_mcp_servers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return reread ? toMcpServer(reread) : null
  }

  async deleteMcpServer(id: string): Promise<boolean> {
    return (await this.write(`DELETE FROM chat_mcp_servers WHERE user_id = ?1 AND id = ?2`, id)) > 0
  }

  /** Enabled servers only: a disabled one must not reach the model through any path. */
  async enabledMcpServers(): Promise<AssistantMcpServer[]> {
    return (await this.listMcpServers()).filter((server) => server.enabled && server.toolMode !== 'off')
  }

  // ---------------------------------------------------------------- memories

  /**
   * The status filter as SQL.
   *
   * `review` means "flagged as unsure, or named by an open conflict", which is what the Memory page's
   * needs-review tab has to show; a memory whose review was resolved drops out of it by itself.
   */
  statusClause(status: string): string {
    switch (status) {
      case 'active': return `status = 'active'`
      case 'current': return `status != 'historical'`
      case 'historical': return `status = 'historical'`
      case 'uncertain': return `status = 'uncertain'`
      case 'review': return `(status = 'uncertain' OR id IN (
        SELECT memory_id FROM chat_memory_reviews WHERE user_id = ?1
        UNION SELECT other_id FROM chat_memory_reviews WHERE user_id = ?1))`
      default: return `1 = 1`
    }
  }
}
