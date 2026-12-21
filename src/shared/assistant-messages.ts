/** Message, saved-message, answer-version, question and source contracts. */
import type { AssistantArtifact } from './assistant-artifacts'
import type { ToolActivity } from './assistant-tools'
/** A note tag or folder the reader pinned to one turn with `#`. */
export interface AssistantTurnScope {
  /**
   * What was pinned: a tag, a folder, or a note the reader added to the turn by hand.
   *
   * A note is not a permission like the other two — it is the reader pointing at one page, the same act
   * as having it open in the notebook, done several at a time from the composer.
   */
  kind: 'tag' | 'folder' | 'note'
  id: string
  name: string
}

export const ASK_QUESTION_TYPES = ['single', 'multi', 'text'] as const

export type AssistantQuestionType = (typeof ASK_QUESTION_TYPES)[number]

/** One question a turn pauses on. `options` is present for single and multi, never for text. */
export interface AssistantQuestion {
  id: string
  title: string
  type: AssistantQuestionType
  options?: string[]
  required: boolean
}

export type AssistantQuestionStatus = 'pending' | 'answered' | 'cancelled' | 'expired'

/** What the reader submits: one value per question, a list for `multi`. */
export type AssistantQuestionAnswers = Record<string, string | string[]>

export interface AssistantQuestionRow {
  id: string
  conversationId: string
  callId: string
  questions: AssistantQuestion[]
  status: AssistantQuestionStatus
  answers: AssistantQuestionAnswers | null
  createdAt: number
  expiresAt: number
}

export const MAX_ASK_QUESTIONS = 3

export const MAX_ASK_OPTIONS = 6

export const ASK_QUESTION_TIMEOUT_MS = 10 * 60_000

/**
 * Reads the model's proposed questions, or null when the shape is not one this app can ask.
 *
 * The wire may hand back anything, so every field is checked here rather than trusted: a question with
 * no id cannot be answered, and a single-choice question with no options cannot be chosen from.
 */
export function normalizeAskedQuestions(raw: unknown): AssistantQuestion[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ASK_QUESTIONS) return null
  const seen = new Set<string>()
  const out: AssistantQuestion[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
    const item = entry as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 40) : ''
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 500) : ''
    if (!id || !title || seen.has(id)) return null
    seen.add(id)
    if (!(ASK_QUESTION_TYPES as readonly string[]).includes(String(item.type))) return null
    const type = item.type as AssistantQuestionType
    let options: string[] | undefined
    if (type !== 'text') {
      if (!Array.isArray(item.options)) return null
      const list = item.options
        .filter((option): option is string => typeof option === 'string')
        .map((option) => option.trim().slice(0, 200))
        .filter(Boolean)
        .slice(0, MAX_ASK_OPTIONS)
      if (list.length < 2) return null
      options = list
    }
    out.push({ id, title, type, required: item.required === true, ...(options ? { options } : {}) })
  }
  return out
}

/** Reads a submission, keeping only the question ids this row actually asked. */
export function normalizeQuestionAnswers(questions: readonly AssistantQuestion[], raw: unknown): AssistantQuestionAnswers {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: AssistantQuestionAnswers = {}
  for (const question of questions) {
    const value = source[question.id]
    if (question.type === 'multi') {
      if (!Array.isArray(value)) continue
      const picked = value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim().slice(0, 200))
        .filter((entry) => question.options?.includes(entry))
      if (picked.length) out[question.id] = [...new Set(picked)]
    } else {
      if (typeof value !== 'string') continue
      const text = value.trim().slice(0, 2_000)
      if (!text) continue
      // A typed "other" is allowed for a choice question only when it is not one of the offered options.
      out[question.id] = text
    }
  }
  return out
}

/** A page the model actually consulted, as the vendor reported it. */
export interface AssistantSource {
  url: string
  title: string
  /** The passage the model leaned on, when the vendor said which one. */
  cited?: string
  /**
   * Where the card leads: a page on the web, or a note in this vault.
   *
   * Absent on every citation stored before notes could be cited, which is why it is optional and why the
   * reader of this field treats a missing value as `web`.
   */
  kind?: 'web' | 'note'
  /** The note the card opens, when `kind` is `note`. A url is not enough: the app opens by id. */
  id?: string
}

/**
 * Whether a reported source is a link a reader can follow.
 *
 * The one check every reader of a vendor's citations makes in common: a chip that leads nowhere reads as
 * a broken app, and a vendor's payload is not a place to trust a string because it arrived in a url field.
 */
export function isSourceUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value)
}

/**
 * Whether a citation names a note in this vault.
 *
 * Checked by id rather than by url: the url a note citation stores is the app's own relative path, which
 * is not a page a browser can be sent to, and the id is what the client opens with. A stored citation
 * whose id is not a note id is read as a web page and must then have a real url, which is what keeps a
 * backup from turning into a card that leads nowhere.
 */
export function isNoteSourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(value)
}

/** A verdict a reader can leave on one answer. */
export const MESSAGE_FEEDBACK = ['up', 'down'] as const

export type MessageFeedback = (typeof MESSAGE_FEEDBACK)[number]

/** How much a reader may say about a downvote. */
export const MAX_FEEDBACK_REASON_CHARS = 500

export interface AssistantMessage {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  /**
   * What the model thought before it answered, when it reported any.
   *
   * Stored with the answer rather than kept only for the live turn, because the fold that shows it is part
   * of the reply: reopening the thread tomorrow has to show the same trace it showed while it streamed.
   * Capped by `MAX_REASONING_CHARS` when the row is written, and empty for a model that says nothing.
   */
  reasoning?: string
  tools: ToolActivity[]
  /**
   * The pages a web search consulted, quoted from the vendor's own report.
   *
   * Kept with the answer because a claim that came from somewhere outside the vault has to say where:
   * the reader is deciding whether to believe a sentence, and "I searched the web" is not a source.
   * Empty for every turn that did not search.
   */
  sources?: AssistantSource[]
  /**
   * What the turn was allowed to read, when the reader pinned it to a note, a folder or a tag.
   *
   * Stored with the reader's own words rather than derived later: the scope is a decision made at the
   * moment of asking, and an answer that only knew one note should still say so when the thread is read
   * back a week later. Absent on every turn that pinned nothing, and on every row written before the
   * column existed.
   */
  scopes?: AssistantTurnScope[]
  /**
   * The follow-up questions the model volunteered for this answer, kept on the answer that produced them.
   *
   * Only the assistant row of a conversation's first turn ever carries them: they are asked for in the same
   * post-turn call that names the thread, and stored on the reply they follow so reopening the thread a week
   * later — or reading it from a backup on another device — shows the same three chips. Absent on a turn that
   * was never given a naming pass, on every row written before the column existed, and on every row whose
   * naming call failed (the answer is honest about having no suggestions rather than inventing filler).
   * Bounded to `MAX_TITLE_SUGGESTIONS`, each trimmed to `MAX_TITLE_SUGGESTION_CHARS`, on the way in and the
   * way back out.
   */
  suggestions?: string[]
  /** Forked conversations anchored at this message, with the copied turn to focus when opened. */
  branches?: Array<{ id: string, title: string, targetMessageId: string }>
  /** The project this turn was answered under, so the thread can say where its brief came from. */
  projectId?: string | null
  /**
   * Attachment ids this message carries, in the order the reader added them. The bytes live under the
   * chat's own object prefix; the ids are what both the transcript and the model call need.
   */
  attachments?: string[]
  status: 'complete' | 'error' | 'cancelled'
  error: string | null
  createdAt: number
  /** `import` marks a message restored from a backup: it is data, never live owner input. */
  source: 'chat' | 'import'
  /**
   * The reader's verdict on this answer, when they gave one.
   *
   * Stored beside the message rather than in a table of its own: a turn has at most one verdict, and the
   * thing that reads it is the transcript. The value is what the column holds, so a backup and a restore
   * agree about what a downvote was.
   */
  feedback?: MessageFeedback
  /**
   * What the reader said was wrong with a downvote, when they said anything.
   *
   * Only a `down` verdict carries one, and it is kept separate from the verdict so the transcript's existing
   * read of `feedback` still names the thumb it shows. Absent for an upvote, a bare downvote, and every row
   * written before a reason could be given.
   */
  feedbackReason?: string
  usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
  /** How long the model took, in milliseconds — the denominator of the tokens-per-second figure. */
  durationMs?: number
  /** Milliseconds from the send to the first text frame; measured in the session that watched it stream. */
  ttftMs?: number | null
  /** The model that answered, kept as text for the same reason a version keeps it. */
  modelLabel?: string
  /**
   * Answers the reader has since regenerated away from, still kept for this turn. The count drives the
   * pager under the bubble; the bodies are fetched when the pager is opened, the same way the notes
   * app's version history lists its snapshots.
   */
  versionCount?: number
  /**
   * When the reader kept this answer, or null for a turn nobody kept.
   *
   * The one piece of the saved state a transcript read carries: the bubble's press has to say whether it is
   * down before anything is written, and a mark the reader made on Tuesday has to still be there on Friday
   * and on another device. A timestamp rather than a flag because the shelf the keeps are listed on orders
   * by when the answer was taken, and the same value says both. Absent on a turn still streaming, which is
   * not a row yet and so cannot be kept.
   */
  savedAt?: number | null
}

/**
 * One answer the reader kept, as the shelf lists it.
 *
 * The thread travels with it because a keep is a pointer into a conversation: the row has to say what it
 * belongs to and be openable, and the server is the only thing that knows which title that thread has now.
 * A reader coming back with only the message id in hand would have to open every thread to find the one
 * that holds it.
 */
export interface SavedMessage {
  id: string
  conversationId: string
  /** The thread's title as it stands now, which the row shows and the shelf opens. */
  conversationTitle: string
  role: 'user' | 'assistant'
  /**
   * The turn's opening lines, with the whitespace flattened.
   *
   * Enough to recognise the answer without opening the thread — the row is a pointer, not a reading surface,
   * and a shelf of full replies is the transcript again in a narrower box.
   */
  excerpt: string
  savedAt: number
  createdAt: number
}

/**
 * How many kept answers one page of the shelf carries.
 *
 * Smaller than a transcript page: these rows are a list to scan for one thing the reader remembers keeping,
 * and a page that needs scrolling past twenty of them to reach the twenty-first answers nothing sooner.
 */
export const SAVED_MESSAGE_PAGE_SIZE = 20

/** How much of a kept answer the shelf row shows. */
export const SAVED_MESSAGE_EXCERPT_CHARS = 160

/**
 * One earlier answer of the same turn.
 *
 * A retry does not stack a second bubble any more: the outgoing answer is filed here and the turn keeps
 * one row, so the reader can page back through what the model actually said and bring any of them back.
 */
export interface AssistantAnswerVersion {
  id: string
  messageId: string
  conversationId: string
  content: string
  /** The trace that answer came with. A version read back has to show the thinking it was written by. */
  reasoning: string
  tools: ToolActivity[]
  sources?: AssistantSource[]
  attachments?: string[]
  suggestions?: string[]
  /** The model that produced it, kept as text: the model may be deleted while the answer is not. */
  modelLabel: string
  usage: { inputTokens: number, outputTokens: number } | null
  durationMs: number
  createdAt: number
}

/**
 * How many displaced answers one turn keeps. The notes app caps its history the same way; without a cap
 * a reader who regenerates twenty times stores twenty answers forever.
 */
export const MAX_ANSWER_VERSIONS = 5

export interface AssistantContextBreakdown {
  system: number
  tools: number
  rules: number
  skills: number
  memory: number
  conversation: number
  reasoning: number
}

export interface ChatStreamEvent {
  type: 'start' | 'text' | 'reasoning' | 'tool' | 'artifact' | 'title' | 'stage' | 'usage' | 'error' | 'done' | 'mcp_problem' | 'notice'
  conversationId?: string
  userMessageId?: string
  assistantMessageId?: string
  title?: string
  /**
   * For `title`: the follow-up questions the naming pass volunteered for the answer it just filed.
   *
   * Sent beside `assistantMessageId`, which is the row they were written on and the row the chips belong
   * under — the frame is what lets the transcript put them there without reading the thread again. Absent
   * when the pass named the thread and volunteered nothing, and never an empty list.
   */
  suggestions?: string[]
  delta?: string
  tool?: ToolActivity
  /**
   * For `artifact`: the draft a tool just created or rewrote.
   *
   * The whole row travels because the panel is showing the text: a frame that carried only an id would
   * make every write a second request before the reader could see what changed.
   */
  artifact?: AssistantArtifact
  change?: 'created' | 'updated' | 'restored'
  stage?: 'reading' | 'searching' | 'generating' | 'waiting'
  usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number }
  /** For `usage`: where the prompt's estimated tokens went. */
  contextBreakdown?: AssistantContextBreakdown
  /** For `mcp_problem`: which external server failed to list, and why. */
  server?: string
  /**
   * For `notice`: something the reader asked for that this turn cannot do.
   *
   * A code rather than a sentence, because the sentence is interface copy and lives in the catalog.
   */
  notice?: 'web_search_unavailable'
  /**
   * For `start`: the token of the run lease this turn holds, so the reader's own tab can release exactly
   * that claim and nothing else's.
   *
   * Sent whenever the turn holds the claim — whether it took the lease itself or the route handed it the
   * token it claimed under. A turn watching somebody else's run has no token to be given.
   */
  runToken?: number
  /** Stable identifier for reconnecting to this run's persisted event log. */
  runId?: number
  error?: string
  code?: string
  message?: string
  finalMessage?: AssistantMessage
}
