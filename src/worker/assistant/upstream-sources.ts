/** Provider response citation and source extraction helpers. */
import { isSourceUrl } from '@shared/assistant'
import type { UpstreamSource } from './upstream-types'
/**
 * The pages named inside one vendor's payload, whichever shape it uses.
 *
 * Three services report a search differently — OpenAI annotates the message, Anthropic sends a result
 * block beside the text that leans on it, Gemini hangs grounding metadata off the candidate — and none
 * of the three is guessable from the others. One reader per shape, called from the parser that already
 * holds the frame, because a second pass over the finished stream would be a second parser to keep in
 * step with the first.
 */
export function sourcesFromOpenAi(annotations: unknown): UpstreamSource[] {
  if (!Array.isArray(annotations)) return []
  const out: UpstreamSource[] = []
  for (const entry of annotations) {
    const citation = (entry as Record<string, unknown>)?.url_citation as Record<string, unknown> | undefined
    const url = citation?.url
    if (!isSourceUrl(url)) continue
    out.push({ url, title: typeof citation?.title === 'string' && citation.title.trim() ? citation.title.trim() : url })
  }
  return out
}

export function sourcesFromAnthropicBlock(block: Record<string, unknown>): UpstreamSource[] {
  if (block.type !== 'web_search_tool_result') return []
  if (!Array.isArray(block.content)) return []
  const out: UpstreamSource[] = []
  for (const entry of block.content) {
    const result = entry as Record<string, unknown>
    if (result.type !== 'web_search_result') continue
    const url = result.url
    if (!isSourceUrl(url)) continue
    out.push({ url, title: typeof result.title === 'string' && result.title.trim() ? result.title.trim() : url })
  }
  return out
}

export function sourcesFromAnthropicCitations(citations: unknown): UpstreamSource[] {
  if (!Array.isArray(citations)) return []
  const out: UpstreamSource[] = []
  for (const entry of citations) {
    const citation = entry as Record<string, unknown>
    const url = citation.url
    if (!isSourceUrl(url)) continue
    out.push({
      url,
      title: typeof citation.title === 'string' && citation.title.trim() ? citation.title.trim() : url,
      ...(typeof citation.cited_text === 'string' && citation.cited_text.trim() ? { cited: citation.cited_text.trim().slice(0, 400) } : {}),
    })
  }
  return out
}

export function sourcesFromGemini(metadata: unknown): UpstreamSource[] {
  const chunks = (metadata as Record<string, unknown> | undefined)?.groundingChunks
  if (!Array.isArray(chunks)) return []
  const out: UpstreamSource[] = []
  for (const entry of chunks) {
    const web = (entry as Record<string, unknown>)?.web as Record<string, unknown> | undefined
    const url = web?.uri
    if (!isSourceUrl(url)) continue
    out.push({ url, title: typeof web?.title === 'string' && web.title.trim() ? web.title.trim() : url })
  }
  return out
}
