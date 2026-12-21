/** Assistant runner limits, retry policy and allowed URL helpers. */
/** Summarising costs a model call, so it only runs once enough history has piled up to be worth it. */
export const SUMMARIZE_THRESHOLD = 8

/**
 * The longest Gemini tool signature kept on a stored call.
 *
 * The value is opaque and usually a few hundred characters; this bound exists so a provider that grows
 * it cannot turn every chip in a long thread into an outsized row.
 */
export const MAX_TOOL_SIGNATURE_CHARS = 8_000

/**
 * The room a turn keeps in its prompt for what the prompt itself cannot know yet.
 *
 * The window was cut against the model's whole context minus a slack figure, so a turn that also meant to
 * use its output allowance — and then appended the tool results a step reads back — went past the ceiling
 * by exactly those two numbers, and nothing could take the prompt back down: the provider's refusal was
 * what the reader saw. The reserve is not one result's worth but several, which is what a multi-step turn
 * carries by the time it answers.
 */
export const TOOL_RESULT_RESERVE_TOKENS = 1_000

/**
 * How much of one old tool answer the model is shown again.
 *
 * Smaller than the bound the reader's own chip is kept under (`MAX_TOOL_PAYLOAD_CHARS`), because this text
 * goes back out on every step of every later turn: a listing from forty messages ago is worth its beginning,
 * not its payload.
 */
export const MAX_HISTORY_TOOL_RESULT_CHARS = 1_500

/**
 * How many citations one turn may carry, and how long each address may be.
 *
 * The same bounds a stored row is read back under (`decodeSources`), applied where the list is built rather
 * than where it is parsed: which pages a vendor names is the vendor's decision, and a row that answers to it
 * is carried every time the thread is opened.
 */
export const MAX_TURN_SOURCES = 20

export const MAX_SOURCE_URL_CHARS = 2_000

/**
 * What the reader is told when the roll-up of their older turns could not be written.
 *
 * The answer still arrives and is still good, so this is not a failure of the turn; it is the one thing
 * about it the reader cannot otherwise see — that the thread behind the answer was left un-condensed, and
 * the window is shorter than they believe it to be.
 */
export const SUMMARY_UNAVAILABLE = 'The assistant could not condense this conversation’s older turns, so this answer sees less of the thread than it should.'

/**
 * The closing advice on every turn whose answer is missing because the model ran out of output room.
 *
 * One sentence, shared by the endings that mean it, because the setting named is the fix in each of them:
 * sending the reader to the model or the key instead is how a turn that merely needed a bigger allowance
 * was reported as a broken setup.
 */
export const RAISE_OUTPUT_CAP = 'Raise “Max output tokens” for this model and ask again.'

/**
 * The same advice for a turn whose ceiling came from the account rather than from the model.
 *
 * Two numbers can answer for one turn — the model's own field, and the assistant-wide limit behind it
 * when that field is empty — and the runner names the one that actually cut the answer, because sending
 * the reader to the other field is how a setting that was never involved gets edited.
 */
export const RAISE_ACCOUNT_OUTPUT_CAP = 'Raise the assistant’s own “Max output tokens” limit and ask again.'

/**
 * What a turn says when a provider rule, not the model, stopped the answer.
 *
 * A refusal is the model's own decision and a filter is the service's, so they are named apart: the reader
 * needs to know whether the model would not answer or was not allowed to. Neither is a cap that can be
 * raised, so both are answered by rephrasing or by another model.
 */
export const TURN_REFUSED = 'The model declined to answer, so the reply above stops where it does. Try rephrasing it, or ask a different model.'

export const TURN_FILTERED = 'The provider cut this reply short under its own content rules, so the answer above stops where it does. Try rephrasing it, or ask a different model.'

/**
 * The deadlines on the model calls that run beside a turn rather than as it.
 *
 * All of them abort the request rather than answer for it, so what is being chosen is how long a reader waits
 * before the turn proceeds without the extra work: the summariser has a whole overflow to read and can
 * afford the most time, the conflict judge is asked about two paragraphs and is the one a writer notices
 * when it is late. The naming pass runs after the reader's answer is already on screen and filed, so it is
 * the shortest leash here — a title that has not arrived by now is not worth making the isolate wait for. A
 * call that runs past its deadline is dropped, not retried, because all three are work the turn can proceed
 * without.
 */
export const SUMMARIZE_DEADLINE_MS = 45_000

export const CONFLICT_JUDGE_DEADLINE_MS = 30_000

/** The naming pass reads one short exchange and writes a dozen words; a quarter of a minute is generous. */
export const NAMING_DEADLINE_MS = 25_000

/**
 * The output ceiling on the naming call, in tokens.
 *
 * A title and at most three follow-up questions do not need the model's whole allowance, and asking for less
 * is the one lever that actually makes this second call cheaper than the turn it follows. Bounded well above
 * the words it means to emit so a chatty model is cut off rather than allowed to run, and the JSON is read
 * from whatever arrived.
 */
export const NAMING_MAX_OUTPUT_TOKENS = 200

/**
 * How many extra attempts a model call gets before the turn reports the failure.
 *
 * Two is enough to ride out the two things that actually happen — a rate limit and a provider blinking —
 * without turning a genuinely broken key into a half-minute of waiting. The retry itself is the wire's
 * (see `streamUpstream`); what the runner supplies is the budget and the key ring behind it.
 */
export const UPSTREAM_RETRY_ATTEMPTS = 2

/**
 * How many models a turn may walk down before it gives up.
 *
 * A chain is meant to be a primary and a spare, not a tour of the reader's whole catalogue: each extra
 * model is another round trip the reader waits through, and one that answers on the fourth try has already
 * spent the patience the first three were trying to save.
 */
export const MAX_FALLBACK_MODELS = 3

/**
 * How many of one step's tool calls run at the same time.
 *
 * The calls a model asks for in one step are usually independent lookups, and running them back-to-back
 * made the reader pay the sum of their waits for work that never depended on each other. Unbounded is the
 * other wrong answer: a turn that invented twelve calls would open twelve database reads or remote tool
 * calls at once, against one shared D1 connection and the reader's own rate limits. Four is where a step
 * that genuinely fans out is already covered and a runaway list still cannot outrun the queue.
 */
export const TOOL_CONCURRENCY = 4

export const MAX_RELEVANT_MEMORIES = 8

/** How much of an Agent's saved skill text rides in the standing prompt. */
export const PROJECT_SKILLS_CHAR_CAP = 12_000

/** How much of a root `AGENTS.md` / `CLAUDE.md` note rides in the standing prompt. */
export const PROJECT_INSTRUCTIONS_CHAR_CAP = 6_000

export const ALWAYS_INCLUDE_PREFERENCES = 4

export const VERDICT_RELATIONSHIPS = ['supersedes', 'refines', 'contradicts', 'complements', 'unrelated']

/**
 * How many stored turns a turn reads before the budget does the cutting.
 *
 * The window is what bounds the prompt, not this number: a 1M-token model can hold more than 200 turns,
 * and reading a generous page costs one indexed query. The old 200 was both the read and the effective
 * ceiling, so early turns fell out of reach of a model that could have read them.
 */
export const CONTEXT_HISTORY_MESSAGES = 400

export const LEASE_RENEW_INTERVAL_MS = 2_000

export const LEASE_RENEW_MIN_CHARS = 200

export function collectAllowedUrls(target: Set<string>, text: string): void {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.!?;:]+$/, '')
    if (!URL.canParse(candidate)) continue
    const url = new URL(candidate)
    if (url.protocol === 'https:' || url.protocol === 'http:') target.add(url.href)
  }
}

/** How many of the most recent turns may carry picture bytes; older ones are named, not re-sent. */
export const IMAGE_RECENT_TURNS = 2
