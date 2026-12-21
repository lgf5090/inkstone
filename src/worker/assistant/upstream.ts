/**
 * Talking to a model provider.
 *
 * Three wire protocols cover the services a reader can bring a key for: the OpenAI chat-completions
 * shape (which DeepSeek, Kimi, Qwen, OpenRouter, vLLM, Ollama and a hundred others imitate), Anthropic's
 * messages API, and Google's Gemini. Each is a streaming, tool-calling endpoint, and each fragments a
 * tool call's arguments across events, so the accumulation below is the part that has to be right — a
 * dropped `arguments` chunk is a tool that silently receives `{}`.
 *
 * The key is put on the request here and nowhere else: no route echoes it, and the browser never holds
 * it. Every address is vetted by the same guard the existing AI relay uses, and redirects are refused,
 * or a reader-supplied base URL would hand the worker an address it never checked.
 *
 * A provider that rate-limits, blinks, or refuses a key is not a turn that has to fail. `retry` is how a
 * caller says a second attempt is worth making, and `rotateKey` is what makes one worth anything on an
 * account that holds several: the retry is attempted only while nothing has been streamed yet, because
 * words the reader has already watched arrive cannot be unsaid by sending the request again.
 *
 * What is *sent* is decided here too, because it is a fact about the wire and not about the turn. Two of
 * those decisions are about money: the head of an Anthropic request — instructions and tool schemas — is
 * the one part of a multi-step turn that never changes, so it is marked as cacheable when it is long
 * enough for the vendor to keep it; and `structured` asks for JSON where a protocol has a field for the
 * request, which is only a request, so a caller reading an answer back still has to cope with prose.
 */
export * from './upstream-types'
export * from './upstream-sources'
export * from './upstream-shared'
export * from './upstream-openai'
export * from './upstream-anthropic'
export * from './upstream-gemini'
export * from './upstream-transport'
