/**
 * The tools the assistant can reach, and the executor that runs them.
 *
 * Three things are enforced here rather than asked of the model, because a model that is confident and
 * wrong is the failure mode this app has to survive:
 *  - **budgets** — a per-turn call cap, a per-tool cap and a duplicate-call refusal, so a reasoning
 *    loop cannot spend the reader's AI quota or write a hundred tasks;
 *  - **validation** — arguments are checked against the same declaration that generates the JSON
 *    Schema the provider is given, so the two can never disagree;
 *  - **approval** — a destructive tool never runs during the turn. `prepare` resolves the exact target
 *    and writes a pending action; `commit` runs only when the reader presses Approve, once, on that
 *    target. The model can propose; it cannot delete.
 *
 * Scheduled runs get read-only tools plus `notify_reader`, so a routine that has drifted cannot edit
 * the vault while nobody is watching.
 */
import type { AssistantToolMode } from '@shared/assistant'
import { ASSISTANT_TOOL_SPECS, WEB_SEARCH_TOOL_NAME, toolPayloadText, toolModeFor } from '@shared/assistant'
import { ToolError, type FieldSpec, type ToolContext, type ToolDefinition } from './tool-contract'
import { DATABASE_TOOLS } from './database-tools'
import { CALENDAR_TOOLS } from './calendar-tools'
import { PROJECT_BOARD_TOOLS } from './project-tools'
import { CLOUDDRIVE_TOOLS } from './clouddrive-tools'
import { IMGBED_TOOLS } from './imgbed-tools'
import { MEMOS_TOOLS } from './memos-tools'
import { BLOG_TOOLS } from './blog-tools'
import { READING_TOOLS } from './reading-tools'
import { RSS_TOOLS } from './rss-tools'
import { SCRIPTSHUB_TOOLS } from './scriptshub-tools'
import { COMPARE_TOOLS } from './compare-tools'
import { ApiError } from '../lib/errors'
import { type AssistantStore } from './store'
import { ARTIFACT_TOOLS } from './artifact-tools'
import { AUTOMATION_TOOLS } from './automation-tools'
import { CODE_TOOLS } from './code-tools'
import { PROJECT_TOOLS, QUESTION_TOOLS, SEARCH_TOOLS, SKILL_TOOLS } from './conversation-tools'
import { EMAIL_TOOLS } from './email-tools'
import { IMAGE_TOOLS } from './image-tools'
import { MEMORY_TOOLS } from './memory-tools'
import { MUSIC_TOOLS } from './music-tools'
import { NAV_TOOLS } from './nav-tools'
import { NOTE_TOOLS } from './note-tools'
import { SUBSCRIPTION_TOOLS } from './subscription-tools'
import { TASK_TOOLS } from './task-tools'
import { firstSentence, tool } from './tool-kit'
import { WEB_TOOLS } from './web-tools'
import { WEBSSH_TOOLS } from './webssh-tools'
export { ToolError } from './tool-contract'

export type { FieldSpec, ToolContext, ToolDefinition, PreparedTarget, ImmediateTool, DestructiveTool } from './tool-contract'
export { MAX_TASKS_FROM_NOTE, TASK_TOOLS } from './task-tools'
export { MEMORY_TOOLS } from './memory-tools'
export { NOTE_TOOLS } from './note-tools'
export { ARTIFACT_TOOLS } from './artifact-tools'
export { AUTOMATION_TOOLS } from './automation-tools'
export { PROJECT_TOOLS, QUESTION_TOOLS, SEARCH_TOOLS, SKILL_TOOLS } from './conversation-tools'
export { IMAGE_TOOLS } from './image-tools'
export { CODE_TOOLS } from './code-tools'
export { WEB_TOOLS } from './web-tools'
export { SUBSCRIPTION_TOOLS } from './subscription-tools'
export { NAV_TOOLS } from './nav-tools'
export { EMAIL_TOOLS } from './email-tools'
export { WEBSSH_TOOLS } from './webssh-tools'

export const ALL_TOOLS: ToolDefinition[] = [
  ...TASK_TOOLS,
  ...MEMORY_TOOLS,
  ...NOTE_TOOLS,
  ...ARTIFACT_TOOLS,
  ...NAV_TOOLS,
  ...EMAIL_TOOLS,
  ...WEBSSH_TOOLS,
  ...AUTOMATION_TOOLS,
  ...PROJECT_BOARD_TOOLS,
  ...SEARCH_TOOLS,
  ...QUESTION_TOOLS,
  ...SKILL_TOOLS,
  ...IMAGE_TOOLS,
  ...CODE_TOOLS,
  ...WEB_TOOLS,
  ...SUBSCRIPTION_TOOLS,
  ...MUSIC_TOOLS,
  ...DATABASE_TOOLS,
  ...CALENDAR_TOOLS,
  ...PROJECT_TOOLS,
  ...CLOUDDRIVE_TOOLS,
  ...IMGBED_TOOLS,
  ...MEMOS_TOOLS,
  ...SCRIPTSHUB_TOOLS,
  ...BLOG_TOOLS,
  ...READING_TOOLS,
  ...RSS_TOOLS,
  ...COMPARE_TOOLS,
]

/**
 * The tools every on-demand turn keeps in its request: the ones a conversation reaches for first, so the
 * common turn does not pay an extra round trip merely to see what it already knew it needed.
 */
const RESIDENT_TOOL_NAMES = new Set([
  'ask_user_question',
  'notify_reader',
  'search',
  'search_notes',
  'search_knowledge',
  'read_note',
  'update_note',
  'create_note',
  'list_tasks',
  'create_task',
  'list_artifacts',
  'read_artifact',
])

export const DEFERRED_TOOL_NAMES = ['load_tool_schemas', 'invoke_tool'] as const

/**
 * The protocol pair behind deferred disclosure.
 *
 * `load_tool_schemas` is how a name in the prompt's catalog becomes a callable schema for the rest of the
 * turn; `invoke_tool` is how a call is made without that second request, which is what keeps a one-shot
 * tool from costing a whole model round trip. Neither is a reader-facing capability, and both are
 * intercepted by the executor rather than run as ordinary functions.
 */
const DEFERRED_TOOLS: ToolDefinition[] = [
  tool({
    name: 'load_tool_schemas',
    permission: 'read',
    internal: true,
    description: 'Load the full parameter schema of one or more tools named in the catalog. Loaded tools stay callable for the rest of this turn.',
    fields: { names: { type: 'array', items: 'string', maxItems: 20, minLength: 1 } },
    async run() {
      throw new ToolError('load_tool_schemas is handled by the executor.')
    },
  }),
  tool({
    name: 'invoke_tool',
    permission: 'read',
    internal: true,
    description: 'Call one tool by name. Its approval, budget, duplicate and failure rules are the real tool\'s, not this wrapper\'s.',
    fields: {
      name: { type: 'string', minLength: 1, maxLength: 120 },
      arguments: { type: 'object', optional: true },
    },
    async run() {
      throw new ToolError('invoke_tool is handled by the executor.')
    },
  }),
]

/**
 * Refuses to start with a tool the reader could never see.
 *
 * The label and approval keys live in the shared spec list because the client renders them; a tool
 * missing from that list would stream a chip with no words, and a spec with no tool would be a menu
 * row that does nothing.
 */
export function assertToolsMatchSpecs(): void {
  const names = new Set<string>()
  for (const definition of ALL_TOOLS) {
    if (names.has(definition.name)) throw new Error(`duplicate assistant tool: ${definition.name}`)
    names.add(definition.name)
    if (definition.internal) continue
    if (!ASSISTANT_TOOL_SPECS.some((spec) => spec.name === definition.name)) {
      throw new Error(`assistant tool missing from ASSISTANT_TOOL_SPECS: ${definition.name}`)
    }
    const spec = ASSISTANT_TOOL_SPECS.find((entry) => entry.name === definition.name)!
    if (spec.permission !== definition.permission) {
      throw new Error(`assistant tool permission disagrees for ${definition.name}`)
    }
    if (Boolean(spec.approvalByDefault) !== Boolean(definition.approvalByDefault)) {
      throw new Error(`assistant tool approval default disagrees for ${definition.name}`)
    }
  }
  for (const spec of ASSISTANT_TOOL_SPECS) {
    if (!names.has(spec.name)) throw new Error(`assistant tool spec has no implementation: ${spec.name}`)
  }
}

// ------------------------------------------------------------- json schema

/**
 * The JSON Schema a provider is given, generated from the same declaration the executor validates
 * against. Two sources for one contract is how a tool ends up advertising a field it then rejects.
 */
export function parametersSchema(fields: Record<string, FieldSpec>): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [name, spec] of Object.entries(fields)) {
    const schema: Record<string, unknown> = { type: spec.type }
    if (spec.description) schema.description = spec.description
    if (spec.enum) schema.enum = [...spec.enum]
    if (spec.minLength !== undefined) schema.minLength = spec.minLength
    if (spec.maxLength !== undefined) schema.maxLength = spec.maxLength
    if (spec.minimum !== undefined) schema.minimum = spec.minimum
    if (spec.maximum !== undefined) schema.maximum = spec.maximum
    if (spec.type === 'array') {
      schema.items = { type: spec.items ?? 'string' }
      if (spec.maxItems !== undefined) schema.maxItems = spec.maxItems
    }
    if (spec.type === 'string') schema.additionalProperties = false
    properties[name] = schema
    if (!spec.optional) required.push(name)
  }
  return { type: 'object', properties, required, additionalProperties: false }
}

/**
 * Checks a model-supplied argument object.
 *
 * Unknown keys are dropped rather than rejected: a model that adds a helpful `note` field has not
 * broken the call, and refusing the whole thing costs a turn. A missing or wrongly-typed required
 * field is refused, because there the tool would be acting on something the model never said.
 */
export function validateArgs(fields: Record<string, FieldSpec>, raw: unknown): Record<string, unknown> {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: Record<string, unknown> = {}
  for (const [name, spec] of Object.entries(fields)) {
    const value = source[name]
    if (value === undefined || value === null) {
      if (value === null && spec.nullable) {
        out[name] = null
        continue
      }
      if (spec.optional) continue
      throw new ToolError(`Missing required argument "${name}".`)
    }
    switch (spec.type) {
      case 'string': {
        if (typeof value !== 'string') throw new ToolError(`"${name}" must be text.`)
        const text = value.trim()
        if (spec.enum && !spec.enum.includes(text)) throw new ToolError(`"${name}" must be one of ${spec.enum.join(', ')}.`)
        if (spec.minLength !== undefined && text.length < spec.minLength) throw new ToolError(`"${name}" is too short.`)
        out[name] = spec.maxLength !== undefined ? text.slice(0, spec.maxLength) : text
        continue
      }
      case 'integer':
      case 'number': {
        const numeric = typeof value === 'number' ? value : Number(value)
        if (!Number.isFinite(numeric)) throw new ToolError(`"${name}" must be a number.`)
        const clamped = Math.min(spec.maximum ?? numeric, Math.max(spec.minimum ?? numeric, numeric))
        out[name] = spec.type === 'integer' ? Math.trunc(clamped) : clamped
        continue
      }
      case 'boolean':
        out[name] = value === true || value === 'true'
        continue
      case 'object':
        if (typeof value !== 'object' || Array.isArray(value)) throw new ToolError(`"${name}" must be an object.`)
        out[name] = value
        continue
      case 'array': {
        if (!Array.isArray(value)) throw new ToolError(`"${name}" must be a list.`)
        const items = spec.items === 'object'
          ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
          : value
            .filter((entry): entry is string => typeof entry === 'string')
            .map((entry) => {
              const trimmed = entry.trim()
              return spec.maxLength !== undefined ? trimmed.slice(0, spec.maxLength) : trimmed
            })
            .filter(Boolean)
        out[name] = spec.maxItems !== undefined ? items.slice(0, spec.maxItems) : items
        continue
      }
      default:
        throw new ToolError(`"${name}" declares an unknown type.`)
    }
  }
  return out
}

// ---------------------------------------------------------------- executor

export interface ExecutorBudget {
  maxToolCalls: number
}

export class ToolExecutor {
  private calls = 0
  private readonly perTool = new Map<string, number>()
  private readonly signatures = new Map<string, number>()
  private readonly failures = new Map<string, number>()
  private readonly approvals = new Map<string, { id: string, toolId: string }>()
  /** Schemas the model asked for this turn; cleared with the executor, because a new turn is a new request. */
  private readonly loaded = new Set<string>()
  /**
   * The same schemas in the order they were loaded.
   *
   * Kept beside the set because position is what a prompt cache sees: a schema appended to the end of the
   * tools array leaves every earlier byte untouched, while one inserted before the protocol pair rewrote
   * the middle of the array for the next request.
   */
  private readonly loadedTools: ToolDefinition[] = []

  constructor(
    private readonly ctx: ToolContext,
    private readonly budget: ExecutorBudget,
    /** This turn's external tools, listed by the runner before the first request goes out. */
    private readonly external: ToolDefinition[] = [],
  ) {}

  get callCount(): number {
    return this.calls
  }

  /** One failed call, counted so a tool that keeps breaking stops being offered the same turn. */
  recordFailure(name: string): void {
    this.failures.set(name, (this.failures.get(name) ?? 0) + 1)
  }

  failureCount(name: string): number {
    return this.failures.get(name) ?? 0
  }

  /**
   * The context one call runs under.
   *
   * The turn's own attachment collector rides along untouched: it belongs to the turn, which is the only
   * party that can put what it holds on the answer, and a second one made here would collect into an
   * array nobody reads.
   */
  private contextFor(callId: string): ToolContext {
    return { ...this.ctx, callId }
  }

  budgetExhausted(): boolean {
    return this.calls >= this.budget.maxToolCalls
  }

  available(): ToolDefinition[] {
    if (this.budget.maxToolCalls <= 0) return []
    const all = this.everyOffered().filter((definition) => !definition.internal)
    if (!this.onDemand()) return all
    // The residents, then the protocol pair, then whatever was loaded this turn — in load order. A loaded
    // schema used to be spliced in before the protocol pair, which changed the array in the middle: every
    // schema after the insertion point stopped matching the previous request's cached prefix.
    return [
      ...all.filter((definition) => RESIDENT_TOOL_NAMES.has(definition.name)),
      ...DEFERRED_TOOLS,
      ...this.loadedTools.filter((definition) => !RESIDENT_TOOL_NAMES.has(definition.name)),
    ]
  }

  /** The tools the reader's policy leaves on the table, before disclosure narrows what is sent. */
  private everyOffered(): ToolDefinition[] {
    const own = this.ctx.mode === 'chat'
      ? ALL_TOOLS
      : ALL_TOOLS.filter((definition) => definition.permission === 'read' || definition.name === 'notify_reader')
    // An automation has no reader watching, so a remote tool that needs an Approve press is not offered.
    const remote = this.ctx.mode === 'chat' ? this.external : this.external.filter((definition) => definition.permission !== 'destructive')
    // A remote server lists its tools in whatever order it likes, and that order is not stable across
    // connections. Sorting by name makes the block the same bytes on every request, so the cache in front
    // of it stays valid.
    const orderedRemote = remote.toSorted((left, right) => left.name.localeCompare(right.name))
    // The reader's policy comes last and can only ever take tools away: it is a ceiling on what the turn
    // may reach, not a second list of things to reach for.
    return [...own, ...orderedRemote].filter((definition) => this.offers(definition))
  }

  private onDemand(): boolean {
    return this.ctx.mode === 'chat' && this.ctx.settings.toolDisclosure === 'on_demand'
  }

  /**
   * The catalog line per tool that disclosure did not send.
   *
   * One line, not the whole schema: the point is to tell the model a tool exists and what it is for,
   * and to let it decide whether loading the arguments is worth a round trip.
   */
  catalogText(): string {
    if (!this.onDemand()) return ''
    const lines = this.everyOffered()
      .filter((definition) => !definition.internal
        && !RESIDENT_TOOL_NAMES.has(definition.name)
        && !this.loaded.has(definition.name))
      .map((definition) => `- ${definition.name}: ${firstSentence(definition.description)}`)
    if (!lines.length) return ''
    return ['Tools you can load when needed (call load_tool_schemas with their names, then invoke_tool):', ...lines].join('\n')
  }

  /**
   * Whether the reader's policy leaves this tool on the table.
   *
   * In chat the answer is the policy itself: a class the reader closed is closed. In an unwatched run
   * there are two more things to say. A tool held for approval is not offered at all, because a card
   * nobody can press is a call that fails rather than one that waits. And `notify_reader` is never taken
   * away there — a routine exists to tell the reader something, so a policy that silenced the telling
   * would leave a schedule that runs every morning and says nothing.
   */
  private offers(definition: ToolDefinition): boolean {
    // A whitelist from the caller is the narrowest rule there is, so it is read before the exceptions
    // below: a template that declared `read_note` only must not still reach the question tool.
    if (this.ctx.allowedTools && !this.ctx.allowedTools.includes(definition.name)) return false
    // The reader's own question is the one tool with a person on the other end of it: it is offered in a
    // conversation whatever the class policy says, because silencing it only makes the model guess. An
    // unwatched run has nobody to ask, so there it is never offered.
    if (definition.name === 'ask_user_question') return this.ctx.mode === 'chat'
    // A capability the deployment does not have, or an address the reader has not configured, takes the
    // tool away before the reader's policy is asked, because no policy can put it back.
    if (definition.requires && !definition.requires(this.ctx.env, this.ctx.settings, this.ctx)) return false
    if (definition.name === 'fetch_url' && this.ctx.mode !== 'chat') return false
    if (this.ctx.settings.toolSettings[definition.name]?.enabled === false) return false
    // An Agent's whitelist can only narrow the account's policy. The explicit-empty case is why the
    // runner passes `projectToolsLimited` beside the list.
    if (this.ctx.projectToolsLimited && !this.ctx.projectTools?.includes(definition.name)) return false
    const mode = this.modeFor(definition)
    if (this.ctx.mode === 'chat') return mode !== 'off'
    return mode === 'auto' || definition.name === 'notify_reader'
  }

  /** The per-Agent override, the per-tool setting, the always-allow grant, then the class policy. */
  private modeFor(definition: ToolDefinition): AssistantToolMode {
    // An external tool's permission is decided by its remote server, and an "always allow" grant is
    // never stored for one. A grant that somehow predates that rule must not be honoured either: the
    // third party's call is held for a press every time, whatever the local settings say.
    const grant = definition.external ? undefined : this.ctx.settings.toolGrants[definition.name]
    const classMode = toolModeFor(this.ctx.settings, definition.permission)
    return this.ctx.projectToolOverrides?.[definition.name]
      ?? this.ctx.settings.toolSettings[definition.name]?.mode
      ?? grant
      ?? (definition.approvalByDefault && classMode === 'auto' ? 'ask' : classMode)
  }

  find(name: string): ToolDefinition | undefined {
    return this.available().find((definition) => definition.name === name)
  }

  policyDefinition(name: string): ToolDefinition | undefined {
    return this.everyOffered().find((definition) => definition.name === name)
  }

  /** The proposal a call produced, keyed by the provider's tool-call id. */
  approvalFor(callId: string): { id: string, toolId: string } | undefined {
    return this.approvals.get(callId)
  }

  /**
   * Answers the protocol call that turns catalog names into schemas.
   *
   * Only a tool the reader's policy actually leaves on the table can be loaded: disclosure shortens the
   * request, it must not become a second route around a closed class or a switched-off tool.
   */
  private loadToolSchemas(rawNames: unknown): unknown {
    const names = Array.isArray(rawNames) ? rawNames.filter((entry): entry is string => typeof entry === 'string') : []
    const loaded: unknown[] = []
    const skipped: string[] = []
    const offered = this.everyOffered()
    for (const name of [...new Set(names)].slice(0, 20)) {
      const definition = offered.find((entry) => entry.name === name && !entry.internal)
      if (!definition) {
        skipped.push(name)
        continue
      }
      this.loaded.add(name)
      if (!this.loadedTools.some((entry) => entry.name === name)) this.loadedTools.push(definition)
      loaded.push({ name, description: definition.description, parameters: parametersSchema(definition.fields) })
    }
    return { loaded, skipped }
  }

  async execute(name: string, rawArgs: unknown, callId: string): Promise<unknown> {
    const definition = this.find(name)
    if (!definition) throw new ToolError(`Tool "${name}" is not available.`)
    // The wrapper is not a call of its own: unwrap it before counting, so budget, duplicate detection,
    // approval and the failure counter all belong to the real tool rather than to the door it came through.
    if (definition.internal && name === 'invoke_tool') {
      const args = validateArgs(definition.fields, rawArgs)
      const inner = this.find(String(args.name))
      if (!inner || inner.internal) throw new ToolError(`Tool "${String(args.name)}" is not available. Load it with load_tool_schemas first.`)
      return await this.execute(inner.name, args.arguments ?? {}, callId)
    }
    if ((this.failures.get(name) ?? 0) >= 3) {
      throw new ToolError(`"${name}" has failed three times in this turn. Try a different approach instead of repeating it.`)
    }
    if (this.calls >= this.budget.maxToolCalls) {
      throw new ToolError('The tool-call budget for this request is spent. Answer with what you already have.')
    }
    const used = this.perTool.get(name) ?? 0
    if (definition.maxCallsPerTurn !== undefined && used >= definition.maxCallsPerTurn) {
      throw new ToolError(`"${name}" was already used ${used} times in this request. Do not call it again.`)
    }
    const args = definition.external ? asArgumentRecord(rawArgs) : validateArgs(definition.fields, rawArgs)
    const signature = `${name}:${stableStringify(args)}`
    if ((this.signatures.get(signature) ?? 0) >= 1) {
      throw new ToolError('This exact call was already made in this request. Use the earlier result instead of repeating it.')
    }
    this.calls++
    this.perTool.set(name, used + 1)
    this.signatures.set(signature, (this.signatures.get(signature) ?? 0) + 1)

    if (definition.internal) {
      if (name === 'load_tool_schemas') return this.loadToolSchemas(args.names)
      throw new ToolError(`"${name}" is handled by the executor.`)
    }
    // A question is not an action on the reader's data, so the approval policy does not apply: the model
    // waits for an answer rather than for a press. Any other read in manual mode would open a card.
    if (definition.name === 'ask_user_question' && definition.permission !== 'destructive') {
      return await definition.run(args, this.contextFor(callId))
    }
    const tainted = this.ctx.untrustedContent?.seen === true
    const networkRead = definition.external || definition.name === 'fetch_url' || definition.name === WEB_SEARCH_TOOL_NAME
    const forceAsk = this.ctx.mode === 'chat' && (definition.name === 'fetch_url' || (tainted && (definition.permission !== 'read' || networkRead)))
    if (!forceAsk && this.modeFor(definition) === 'auto') {
      // A read or a write *is* the call. A deletion goes through the same prepare/commit pair the
      // approval card runs, minus the wait: skipping `prepare` would also skip the lookup that decides
      // what this tool is allowed to touch.
      if (definition.permission !== 'destructive') return await definition.run(args, this.contextFor(callId))
      const prepared = await definition.prepare(args, this.contextFor(callId))
      return await definition.commit(prepared.targetId, this.contextFor(callId), args)
    }
    if (!this.ctx.conversationId) throw new ToolError(`"${name}" needs the reader's approval and can only be used in chat.`)
    // A deletion looks its target up, and the card reads that name back. A read or a write has no such
    // lookup, so what the model proposed is kept whole instead: approving replays exactly the call that
    // was shown, which is the same promise the deletion path keeps by remembering its target.
    const prepared = definition.permission === 'destructive'
      ? await definition.prepare(args, this.contextFor(callId))
      : {
          targetId: '',
          targetLabel: typeof args.title === 'string'
            ? args.title
            : typeof args.query === 'string'
              ? args.query
              : typeof args.id === 'string' ? args.id : '',
        }
    const action = await this.ctx.store.createPendingAction({
      conversationId: this.ctx.conversationId,
      tool: definition.name,
      targetId: prepared.targetId,
      targetLabel: prepared.targetLabel,
      // What the model proposed, kept so approving runs exactly that and not a re-derivation.
      args: definition.permission === 'destructive' && !definition.external && !definition.keepArgs ? undefined : args,
    })
    this.approvals.set(callId, { id: action.id, toolId: callId })
    return {
      status: 'awaiting_reader_approval',
      action: `${definition.name} ${prepared.targetLabel}`.trim(),
      note: 'Nothing has changed yet. The reader now sees an Approve button for exactly this action. Tell them briefly what you proposed. Do not call this tool again for the same item, and do not say it is done.',
    }
  }
}

/** A remote tool decides what a valid argument object is; this only refuses the things that are not one. */
function asArgumentRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
}

/**
 * Runs a proposal the reader approved.
 *
 * The pending row is claimed first, so a double press, a second device and a retry after a failed
 * commit all run the target at most once — and only ever on the target that was shown.
 */
export async function runApprovedAction(store: AssistantStore, ctx: ToolContext, actionId: string, argsOverride?: Record<string, unknown>) {
  const stored = await store.getPendingAction(actionId)
  if (!stored) throw ApiError.notFound('This action no longer exists.')
  const definition = new ToolExecutor(
    ctx,
    { maxToolCalls: 1 },
    [...(ctx.externalByName?.values() ?? [])],
  ).policyDefinition(stored.tool)
  if (!definition) throw ApiError.conflict('This tool is no longer enabled for the reader. Ask again to get a new approval.')
  if (stored.status === 'expired') {
    await store.resolvePendingAction(actionId, { status: 'expired' })
    throw ApiError.conflict('This request expired. Ask again to get a new one.')
  }
  // A reader who accepted only some hunks sends the text they chose. It is a new proposal, so it goes
  // through the same field validation as the one the model made; a destructive call cannot be reshaped
  // this way, because its target was already decided.
  const args = argsOverride && definition.permission !== 'destructive' && !definition.external
    ? validateArgs(definition.fields, argsOverride)
    : stored.args ?? {}
  if (!(await store.claimPendingAction(actionId, 'approved'))) {
    throw ApiError.conflict('This action was already handled.')
  }
  let output: unknown
  try {
    // A deletion is redone from the target it named. A read or a write has no target to redo from, so the
    // arguments that were shown on the card are replayed whole — the call the reader approved, and no
    // other.
    output = definition.permission === 'destructive'
      ? await definition.commit(stored.targetId, ctx, args)
      : await definition.run(args, {
          ...ctx,
          callId: stored.id,
          ...(definition.name === 'fetch_url' && typeof args.url === 'string' && URL.canParse(args.url)
            ? { allowedUrls: new Set([new URL(args.url).href]) }
            : {}),
        })
  } catch (error) {
    await store.resolvePendingAction(actionId, {
      status: 'failed',
      error: error instanceof ToolError ? error.message : 'The action failed.',
    })
    if (!(error instanceof ToolError)) console.error('[inkstone] approved assistant action failed:', error instanceof Error ? error.message : error)
  }
  return {
    action: await store.getPendingAction(actionId),
    // A tool that answers with something hands it back, so the card's call can be read afterwards: an
    // approved remote call is otherwise the one tool result no thread ever shows.
    ...(output === undefined ? {} : { result: toolPayloadText(output) }),
  }
}

export async function cancelApprovedAction(store: AssistantStore, actionId: string) {
  const stored = await store.getPendingAction(actionId)
  if (!stored) throw ApiError.notFound('This action no longer exists.')
  if (stored.status !== 'pending') return stored
  await store.resolvePendingAction(actionId, { status: 'cancelled' })
  return await store.getPendingAction(actionId)
}

export { readableNoteIds } from './note-scope'
