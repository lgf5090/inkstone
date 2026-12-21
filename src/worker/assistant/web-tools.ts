/** URL fetching tool definition and readable-text helpers for the assistant. */
import { WEB_SEARCH_TOOL_NAME, webSearchConfigured } from '@shared/assistant'
import { webSearchEngineFor } from '@shared/web-search-engines'
import { ToolError, type ToolDefinition } from './tool-contract'
import { searchWeb } from './web-search'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'
import { NO_REDIRECT, isRedirectResponse } from '../lib/no-redirect'
import { readBoundedBytes } from '../lib/body-stream'
import { tool } from './tool-kit'
/** How much of a page is kept: enough for an article, small enough to sit in one turn's budget. */
export const FETCH_URL_MAX_BYTES = 512 * 1024

export const FETCH_URL_MAX_CHARS = 24_000

/** The handful of entities a page actually uses, plus the numeric form for the rest. */
export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,6});/g, (_, code: string) => String.fromCodePoint(Number(code)))
}

/**
 * The words of a page, without its markup.
 *
 * Deliberately not a parser: what the model needs is the text and where it came from, and a dependency
 * for that would be a dependency for every turn. Scripts, styles and comments are dropped whole — their
 * contents are not prose and would otherwise arrive as the bulk of the answer — and block ends become
 * newlines so paragraphs survive.
 */
export function readableText(html: string): { title: string, text: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '')
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|section|article|li|h[1-6]|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  return {
    title: title.slice(0, 200),
    text: decodeEntities(body).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(),
  }
}

export const WEB_TOOLS: ToolDefinition[] = [
  tool({
    name: WEB_SEARCH_TOOL_NAME,
    permission: 'read',
    // Two, the same ceiling the note-side search carries: one search to ask the question and one to refine
    // it is a working turn, and past that a model is paging through results with the reader's clock running.
    maxCallsPerTurn: 2,
    // Not offered without a channel that could answer. The switch in the composer then says why rather than
    // letting the model call a tool that would answer with a configuration error on every turn — and for a
    // hosted engine the missing thing is a key rather than an address, which is the same refusal said about
    // the other half of what an engine needs.
    requires: (_env, settings, ctx) => webSearchConfigured(settings, Boolean(ctx.webSearchKey)),
    description: 'Search the web through the engine the reader picked and get back titles, addresses and short excerpts. Use it when the answer needs what is true out there now, or a fact you are not sure of. It searches only that engine and cannot read a page: use fetch_url for one you already have the address of.',
    fields: {
      query: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'What to search for, in the words a search engine understands.',
      },
    },
    async run(args, ctx) {
      const query = String(args.query)
      const engine = webSearchEngineFor(ctx.settings.webSearchEngine)
      // A vendor's address is written down in the engine table; only a self-hosted engine reads the one the
      // reader typed, and an empty one of those still means the tool is off.
      const endpoint = (engine.selfHosted ? ctx.settings.webSearchEndpoint : engine.endpoint ?? '').trim()
      const apiKey = ctx.webSearchKey ?? ''
      // Unreachable through the executor, which will not offer the tool without what its engine asks for; said
      // anyway because a scheduled run and an approval replay both reach `run` by other doors.
      if (!endpoint) throw new ToolError('Web search has no engine configured. Set one under Assistant settings.')
      if (engine.requiresKey && !apiKey) {
        throw new ToolError(`Web search needs a key for ${engine.name}. Store one under Assistant settings.`)
      }
      let hits
      try {
        hits = await searchWeb({ engine, endpoint, query, apiKey })
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : 'The search engine did not answer.')
      }
      if (ctx.untrustedContent) ctx.untrustedContent.seen = true
      for (const hit of hits) {
        if (ctx.allowedUrls && URL.canParse(hit.url)) ctx.allowedUrls.add(new URL(hit.url).href)
      }
      return {
        query,
        results: hits,
        ...(hits.length
          ? { note: 'Cite the pages you used by their url. The reader sees these as source cards.' }
          : { note: 'That engine returned nothing for this query. Answer without it or rephrase the search.' }),
      }
    },
  }),
  tool({
    name: 'fetch_url',
    permission: 'read',
    // Three is enough to read a page and the two it points at; past that a model is wandering.
    maxCallsPerTurn: 3,
    description: 'Read one public web page and return its text. Use it when the reader gives a link, or when an answer needs what a page actually says rather than what you remember about it. It cannot log in, follow a redirect, or reach a private address.',
    fields: {
      url: {
        type: 'string',
        minLength: 8,
        maxLength: 2048,
        description: 'An absolute https URL of a public page.',
      },
    },
    async run(args, ctx) {
      let target: URL
      try {
        target = assertRelayableEndpoint(String(args.url))
      } catch {
        throw new ToolError('Only a public http(s) URL can be read.')
      }
      // https only: a plain-http page can be rewritten in transit, and the model has no way to tell.
      if (target.protocol !== 'https:') throw new ToolError('Only an https URL can be read.')
      if (!ctx.allowedUrls?.has(target.href)) {
        throw new ToolError('That URL was not provided by the reader or found by this turn\'s search. Ask for the link before fetching it.')
      }
      const controller = new AbortController()
      const deadline = Date.now() + 15_000
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 15_000)
      let bytes: Uint8Array
      let mime = ''
      try {
        const response = await fetch(target.toString(), {
          redirect: NO_REDIRECT,
          headers: { 'user-agent': 'Inkstone-Chat/1.0', accept: 'text/html,text/plain,application/json' },
          signal: controller.signal,
        })
        if (isRedirectResponse(response)) throw new ToolError('That URL redirects, which this tool does not follow.')
        if (!response.ok) throw new ToolError(`That URL returned ${response.status}.`)
        mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
        if (!/^(?:text\/|application\/(?:json|xml|xhtml\+xml))/.test(mime)) {
          throw new ToolError(`That URL is ${mime || 'an unknown type'}, which is not a page this tool can read.`)
        }
        const declared = Number(response.headers.get('content-length') ?? 0)
        if (declared > FETCH_URL_MAX_BYTES) throw new ToolError('That page is too large to read in one turn.')
        bytes = await readBoundedBytes(response.body, {
          maxBytes: FETCH_URL_MAX_BYTES,
          deadline,
          tooLarge: () => new ToolError('That page is too large to read in one turn.'),
        })
      } catch (error) {
        if (error instanceof ToolError) throw error
        throw new ToolError(timedOut ? 'That URL took too long to answer.' : 'That URL could not be reached.')
      } finally {
        clearTimeout(timer)
      }
      if (ctx.untrustedContent) ctx.untrustedContent.seen = true
      const raw = new TextDecoder().decode(bytes)
      const page = /html|xml/.test(mime) ? readableText(raw) : { title: '', text: raw.trim() }
      return {
        url: target.toString(),
        title: page.title,
        text: page.text.slice(0, FETCH_URL_MAX_CHARS),
        ...(page.text.length > FETCH_URL_MAX_CHARS ? { truncated: true } : {}),
      }
    },
  }),
]
