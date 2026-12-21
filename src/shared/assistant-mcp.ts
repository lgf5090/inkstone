/** MCP server configuration, authorization and catalog contracts. */
import { ASSISTANT_TOOL_MODES } from './assistant-settings'
/**
 * An external MCP server the reader added.
 *
 * `toolMode` is the whole safety story for a third party: its tools can be hidden from the model, offered
 * but gated behind an approval card for every call, or run on the model's own say-so. Nothing is auto by
 * default — a server the reader pasted in from a blog post gets no write access to their notes silently.
 */
export const ASSISTANT_MCP_TOOL_MODES = ASSISTANT_TOOL_MODES

export type AssistantMcpToolMode = (typeof ASSISTANT_TOOL_MODES)[number]

/**
 * The transports this client can speak, and what each one needs before it works.
 *
 * The protocol names three. `streamableHttp` is one address that takes `POST`s, which is what a server
 * built this year speaks. `sse` is the older shape: a `GET` that stays open, an `endpoint` event naming
 * where to post, and every answer — the handshake's as much as a tool call's — arriving back on that same
 * stream. `stdio` cannot be here: it starts a child process, and a worker has none. A server that is only
 * a local command is used through a tunnel that fronts it with one of the two HTTP transports.
 *
 * Both of these require https, so a local server on plain http over a tunnel has to have https in front
 * of it first; that is the transport's own rule, not a setting.
 */
export const ASSISTANT_MCP_TRANSPORTS = ['streamableHttp', 'sse'] as const

export type AssistantMcpTransport = (typeof ASSISTANT_MCP_TRANSPORTS)[number]

/**
 * What the reader knows about one server's login without the worker opening the vault.
 *
 * Nothing here is a credential. The token itself stays ciphertext at rest and never crosses this boundary,
 * because the screen that shows it is the one a screenshot goes from — and a reader does not need to see
 * their own bearer token to notice that a server is authorized until Friday.
 */
export interface AssistantMcpAuthorization {
  /** The identity provider this server sends its readers to, once discovered. */
  issuer: string
  /** The scopes the resource asked for. Empty means the server asked for none, not that none were given. */
  scopes: string[]
  /** True when there is a token to send — which is not the same as it still working. */
  authorized: boolean
  /** When the stored token stops working, or 0 when the issuer never said. */
  expiresAt: number
  /**
   * The client id this app holds at that issuer.
   *
   * Public by the spec's own terms: it rides in the address bar on every redirect. It is shown so the
   * reader can see which of their registered apps this is — and so "withdraw the registration" has
   * something to name.
   */
  clientId: string
  /**
   * True when the id came from the issuer's own registration endpoint rather than from the reader's hands.
   *
   * Only a dynamic registration can be withdrawn at the issuer (RFC 7592), because that is the only one
   * this app was ever handed the means to delete. A hand-typed id can only be forgotten here.
   */
  dynamic: boolean
}

export interface AssistantMcpServer {
  id: string
  label: string
  url: string
  /** Free text the reader types about the third party; shown on its card. */
  description: string
  transport: AssistantMcpTransport
  /** How long one listing or call may take. A slow third party is the reader's call, within bounds. */
  timeoutSeconds: number
  enabled: boolean
  /** What every tool of this server does unless the reader has said otherwise for that one tool. */
  toolMode: AssistantMcpToolMode
  /**
   * One tool's own answer, for the tools the reader has singled out.
   *
   * Kept as exceptions rather than as a row per tool because a tool the server adds later must arrive
   * usable: a server whose whole point is `search` should not have every new function hidden behind a
   * settings visit. A name here that the server no longer offers simply stops matching anything, and a
   * name set back to what the server already says is dropped, so this stays the list of tools the reader
   * has actually disagreed about.
   */
  toolModes: Record<string, AssistantMcpToolMode>
  /** Whether any request header is stored. The values themselves never leave the worker. */
  hasKey: boolean
  /** The OAuth arrangement, once the reader started one. Null means this server has never been asked. */
  authorization: AssistantMcpAuthorization | null
  createdAt: number
  updatedAt: number
}

/**
 * What one tool of a server may do: the reader's own answer for that tool, or the server's.
 *
 * One function rather than a ternary in each of the three places that ask — the listing that offers the
 * tool, the call that runs it, and the row that shows it — because two spellings of "which one wins" is
 * how a tool ends up looking switched off and answering anyway.
 */
export function mcpToolModeFor(
  server: Pick<AssistantMcpServer, 'toolMode' | 'toolModes'>,
  remoteName: string,
): AssistantMcpToolMode {
  return server.toolModes[remoteName] ?? server.toolMode
}

/** Bounds on what one server's own settings may be, checked in the route and mirrored by the form. */
export const MAX_MCP_DESCRIPTION_CHARS = 240

export const MAX_MCP_HEADERS = 8

export const MAX_MCP_HEADER_NAME_CHARS = 64

export const MAX_MCP_HEADER_VALUE_CHARS = 1024

export const MIN_MCP_TIMEOUT_SECONDS = 5

export const MAX_MCP_TIMEOUT_SECONDS = 120

export const DEFAULT_MCP_TIMEOUT_SECONDS = 30

/** The characters a header name may use, which is the wire's own token set rather than a guess. */
export const MCP_HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export function isMcpHeaderName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_MCP_HEADER_NAME_CHARS && MCP_HEADER_NAME_RE.test(name)
}

/**
 * The headers box, read line by line.
 *
 * Every client's own config spells these differently — a JSON blob uses `Name: value`, a form uses
 * `Name=value` — and the box is where a reader pastes one, so both are accepted rather than making them
 * translate. A bad name is reported instead of dropped: a header silently missing is a 401 the reader
 * cannot explain.
 */
export function parseMcpHeaderLines(text: string): { headers: Record<string, string>, problems: string[] } {
  const headers: Record<string, string> = {}
  const problems: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const at = line.search(/[:=]/)
    const name = (at < 0 ? line : line.slice(0, at)).trim()
    const value = at < 0 ? '' : line.slice(at + 1).trim()
    if (!isMcpHeaderName(name)) {
      problems.push(name || line)
      continue
    }
    headers[name] = value.slice(0, MAX_MCP_HEADER_VALUE_CHARS)
  }
  return { headers, problems }
}

/** Why one entry of a pasted config file cannot be used, in codes the client turns into its own words. */
export type McpImportSkip = 'command' | 'no_url' | 'not_http' | 'transport'

export interface McpImportResult {
  servers: { name: string, url: string, transport: AssistantMcpTransport, headers?: Record<string, string> }[]
  skipped: { name: string, reason: McpImportSkip }[]
}

/**
 * A pasted `mcpServers` block, as every MCP client's README spells it.
 *
 * The shape is the reference clients' own, so a reader can copy a snippet from a server's page and paste
 * it here untouched. What this app cannot run is reported as a skipped entry rather than failing the
 * paste: one `stdio` server in a list of five must not hide the four that work.
 */
export function parseMcpServerJson(text: string): McpImportResult {
  const servers: McpImportResult['servers'] = []
  const skipped: McpImportResult['skipped'] = []
  const parsed = JSON.parse(text) as unknown
  const block = (parsed ?? {}) as { mcpServers?: unknown }
  const entries = block.mcpServers && typeof block.mcpServers === 'object' && !Array.isArray(block.mcpServers)
    ? Object.entries(block.mcpServers as Record<string, unknown>)
    : null
  if (entries === null) throw new Error('no mcpServers block')
  for (const [name, value] of entries) {
    const entry = (value ?? {}) as { type?: unknown, url?: unknown, headers?: unknown, command?: unknown }
    if (typeof entry.command === 'string') {
      skipped.push({ name, reason: 'command' })
      continue
    }
    // The two spellings every client's config uses for the two address shapes, and an entry that names
    // neither is read as the current one, which is what a bare `url` has always meant.
    const type = typeof entry.type === 'string' ? entry.type.trim() : ''
    const transport: AssistantMcpTransport | null = type === '' || type === 'streamableHttp' || type === 'http'
      ? 'streamableHttp'
      : type === 'sse'
        ? 'sse'
        : null
    if (transport === null) {
      skipped.push({ name, reason: 'transport' })
      continue
    }
    if (typeof entry.url !== 'string' || !entry.url.trim()) {
      skipped.push({ name, reason: 'no_url' })
      continue
    }
    if (!entry.url.trim().startsWith('https://')) {
      skipped.push({ name, reason: 'not_http' })
      continue
    }
    const headers: Record<string, string> = {}
    if (entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers)) {
      for (const [headerName, headerValue] of Object.entries(entry.headers as Record<string, unknown>)) {
        if (isMcpHeaderName(headerName) && typeof headerValue === 'string') {
          headers[headerName] = headerValue.slice(0, MAX_MCP_HEADER_VALUE_CHARS)
        }
      }
    }
    servers.push({
      name: name.slice(0, MAX_MCP_LABEL_CHARS),
      url: entry.url.trim().slice(0, MAX_MCP_URL_CHARS),
      transport,
      ...(Object.keys(headers).length ? { headers } : {}),
    })
  }
  return { servers, skipped }
}

export const MAX_MCP_SERVERS = 8

export const MAX_MCP_TOOLS_PER_SERVER = 24

/** A reader's own per-tool answers are bounded the way the listing itself is. */
export const MAX_MCP_TOOL_OVERRIDES = 200

/** How much of a tool's published argument form the card keeps. It is shown, never parsed here. */
export const MAX_MCP_SCHEMA_CHARS = 4000

/** A tool name the upstreams accept: `^[a-zA-Z0-9_-]{1,64}$` after namespacing. */
export const MAX_MCP_TOOL_NAME_CHARS = 64

export const MAX_MCP_LABEL_CHARS = 60

export const MAX_MCP_URL_CHARS = 2048

/**
 * The name one remote tool is offered under.
 *
 * Both sides need the same answer: the worker builds it to offer the tool and to resolve a call back to its
 * server, and the transcript reads it back the other way to say which third party a past call went to. A
 * second copy of this spelling on the client would drift from the one the model was given.
 */
export function mcpToolName(serverId: string, remoteName: string): string {
  const owner = serverId.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()
  const clean = remoteName.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_MCP_TOOL_NAME_CHARS - 8)
  return `mcp_${owner}_${clean}`.slice(0, MAX_MCP_TOOL_NAME_CHARS)
}

/**
 * Which configured server a namespaced name came from, and the tool's own name back out of it.
 *
 * Only the six-character owner survives the round trip, so the remote name read back is the sanitized one
 * the wire carries — good enough to name a card, and never what a call is built from: the worker resolves
 * the real name by listing the server it matched.
 */
export function mcpToolOrigin(name: string, servers: readonly { id: string, label: string }[]): { serverId: string, serverLabel: string, remoteName: string } | null {
  for (const server of servers) {
    const prefix = mcpToolName(server.id, '')
    if (!name.startsWith(prefix)) continue
    return { serverId: server.id, serverLabel: server.label, remoteName: name.slice(prefix.length) }
  }
  return null
}

/** What one external tool looks like after listing, in the shape the composer and executor both need. */
export interface AssistantMcpTool {
  /** The namespaced name the model is offered. */
  name: string
  /** The server's own name for it, which is what `tools/call` must carry. */
  remoteName: string
  serverId: string
  serverLabel: string
  description: string
  /** What this tool does: its own answer when the reader gave one, the server's otherwise. */
  mode?: AssistantMcpToolMode
  /**
   * The tool's own `inputSchema`, as text.
   *
   * Kept so the card can answer "what does this one take?" — the question a reader has before deciding
   * whether to hand a third party the reach it is asking for. Text rather than a parsed object because
   * nothing here reads it: it is shown, and a schema this app cannot parse is still worth showing.
   */
  inputSchema?: string
}

/**
 * One server's listing as the settings screen draws it.
 *
 * Cheaper than a tool definition: nothing here can be called, so the screen can ask every server —
 * including the ones switched off at the server level — what it offers without opening a session per
 * turn. `serverId` is what groups them back under their card.
 */
/**
 * One server as its own editor opens it.
 *
 * The header names are here and the values are not: the form has to show what is already configured — a
 * blank box reads as "nothing is set", and a box that came back filled would put a token in a browser.
 * They are fetched per server rather than listed, because reading them means decrypting the row.
 */
export interface AssistantMcpServerDetail {
  server: AssistantMcpServer
  headerNames: string[]
}

export interface AssistantMcpCatalogEntry {
  serverId: string
  serverLabel: string
  /** Every tool the server offers, with the mode each one is running under and its argument form. */
  tools: AssistantMcpTool[]
  /** Why this server answered nothing, in the reader's own language where the client can say it. */
  error?: string
}

/**
 * One third party that would not answer, with the part the screen can act on.
 *
 * `needsAuthorization` travels as a flag rather than being read back out of `error`, because `error` is a
 * sentence — it is shown to a reader in their own language, and re-parsed by anybody who wanted a button out
 * of it would find one only in the language the worker happened to write it in.
 */
export interface AssistantMcpProblem {
  serverId: string
  label: string
  error: string
  /** True when the refusal was for want of a login, which is the one refusal this app can fix from here. */
  needsAuthorization: boolean
}
