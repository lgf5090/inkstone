/** Native web search protocol and tool-name helpers. */
import { webSearchEngineFor } from './web-search-engines'
import type { AssistantSettings } from './assistant-settings'
/**
 * The protocols with a vendor-side web search that can simply be asked for.
 *
 * Everywhere else the switch can only work by pinning a search-capable tool from the reader's own MCP
 * servers, which is why the composer asks before it offers the switch at all.
 */
export const SEARCH_NATIVE_PROTOCOLS: ReadonlySet<string> = new Set(['anthropic', 'gemini'])

/**
 * The assistant's own search tool, executed by the worker against the reader's configured search address.
 *
 * Named apart from the vendor's search because the two are different things: this one is a tool call the
 * worker answers itself, so it works on every protocol, while the vendor-side one only exists on the two
 * protocols above and is preferred wherever it does.
 */
export const WEB_SEARCH_TOOL_NAME = 'web_search'

/**
 * Whether the built-in search tool has a channel it could actually use.
 *
 * The answer depends on which engine the reader picked, because the kinds differ in what they wait for: a
 * self-hosted engine has no address until one is written, a vendor's API has its own address written down
 * and answers only for a key — a key stored encrypted in its own row, never in this blob, so settings alone
 * cannot tell whether the reader has one. That is what `keyStored` is for. And DuckDuckGo's Instant Answer
 * waits for nothing at all: no address to write, no key to store, which is why "needs no key" and "is
 * self-hosted" are two different questions and cannot share one branch.
 *
 * A caller that cannot ask leaves it out, and an unknown is then taken at the reader's word: the composer
 * has only these settings to read, and telling a reader with a stored key that nothing could search would
 * be the likelier lie. A server-side caller must pass it — offering a keyed engine's tool without a key is
 * a call that can only fail, and the reader would read that failure as the engine being broken.
 */
export function webSearchConfigured(
  settings: Pick<AssistantSettings, 'webSearchEndpoint' | 'webSearchEngine'>,
  keyStored?: boolean,
): boolean {
  const engine = webSearchEngineFor(settings.webSearchEngine)
  if (engine.selfHosted) return settings.webSearchEndpoint.trim().length > 0
  if (!engine.requiresKey) return true
  return keyStored !== false
}

/**
 * Whether a remote tool's name suggests it can search the web.
 *
 * The fallback for an MCP server that really does search, and only consulted when the built-in tool above
 * is not configured: a name matched by this test can still be an unrelated lookup, so a first-party tool
 * the reader pointed at their own engine outranks a guess about somebody else's.
 */
export function looksLikeSearchTool(name: string): boolean {
  return /search|query|web|browse/i.test(name)
}
