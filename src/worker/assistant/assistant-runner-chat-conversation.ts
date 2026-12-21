/** Conversation preparation for chat turns: retry, continue and new-message flows. */
import { MAX_MESSAGE_CHARS } from '@shared/assistant'
import type { AssistantMessage, ChatStreamEvent } from '@shared/assistant'
import type { AssistantConversation } from '@shared/assistant-conversations'
import { MAX_CHAT_ATTACHMENTS, titleFromMessage } from '@shared/assistant'
import { ApiError } from '../lib/errors'
import { collectAllowedUrls } from './assistant-runner-config'
import type { TurnInput } from './assistant-runner-types'
import { AssistantRunnerChatBase } from './assistant-runner-chat-base'
export abstract class AssistantRunnerChatConversation extends AssistantRunnerChatBase {

  async prepareConversation(
    input: TurnInput,
    existing: AssistantConversation | null,
    message: string,
  ): Promise<{ conversation: AssistantConversation; reuseId: string | null; wasNewConversation: boolean; titleEvent: ChatStreamEvent | null; continueFrom: AssistantMessage | null }> {
    let conversation = existing
    let titleEvent: ChatStreamEvent | null = null
    let reuseId: string | null = null
    // Whether this turn is the one that made the conversation. The naming pass only runs for a thread it
    // just created: a later turn cannot rename it (the reader may have titled it themselves by then), and a
    // retry that reuses a row is answering inside an already-named thread, so `complete` on its own is not
    // enough to decide "this is the first answer of a fresh conversation".
    let wasNewConversation = false
    // The caller's claim, when it made one; a turn that creates its own conversation claims below.
    this.runToken = this.deps.runToken ?? null
    if (input.retry) {
      if (!conversation) throw ApiError.badRequest('There is nothing to retry without a conversation.')
      if (input.retryFromMessageId) {
        // A turn picked out of the middle of the thread. Everything after it was written on top of the
        // answer being replaced, so it goes with that answer. The old answer is filed first and the live
        // row is replaced only when the new answer is ready.
        const target = await this.store.getMessage(input.retryFromMessageId)
        if (!target || target.conversationId !== conversation.id) throw ApiError.notFound('Message not found')
        if (target.role !== 'assistant') throw ApiError.badRequest('Only an answer can be asked again.')
        // Read from the anchor rather than from a page: a thread longer than one page has rows that no
        // page containing the newest turn will ever return.
        const later = await this.store.messagesAfter(conversation.id, target.id)
        reuseId = target.id
        await this.store.archiveAnswerVersion({
          messageId: target.id,
          conversationId: conversation.id,
          content: target.content,
          reasoning: target.reasoning,
          tools: target.tools,
          sources: target.sources,
          attachments: target.attachments,
          suggestions: target.suggestions,
          modelLabel: target.modelLabel ?? '',
          usage: target.usage,
          durationMs: target.durationMs,
          createdAt: target.createdAt,
        })
        for (const entry of later) await this.store.deleteMessage(entry.id)
        // The rollup described rows that no longer stand as they were.
        await this.store.clearSummary(conversation.id)
      } else {
        // Drop the failed reply, then answer the reader's own last message again.
        const last = await this.store.lastMessage(conversation.id)
        if (last && last.role === 'assistant' && last.status === 'complete') {
          reuseId = last.id
          await this.store.archiveAnswerVersion({
            messageId: last.id,
            conversationId: conversation.id,
            content: last.content,
            reasoning: last.reasoning,
            tools: last.tools,
            sources: last.sources,
            attachments: last.attachments,
            suggestions: last.suggestions,
            modelLabel: last.modelLabel ?? '',
            usage: last.usage,
            durationMs: last.durationMs,
            createdAt: last.createdAt,
          })
        } else if (last && last.role === 'assistant') {
          reuseId = last.id
        }
      }
      const previous = await this.store.lastUserMessage(conversation.id)
      if (!previous) throw ApiError.conflict('Nothing to retry.')
      if (previous.source === 'import') {
        throw ApiError.conflict('A message restored from a backup cannot be retried. Send a new one instead.')
      }
      collectAllowedUrls(this.turnAllowedUrls, previous.content)
    } else if (input.continueTurn) {
      if (!conversation) throw ApiError.badRequest('There is nothing to continue without a conversation.')
      const last = await this.store.lastMessage(conversation.id)
      if (!last || last.role !== 'assistant') throw ApiError.conflict('There is no answer to continue.')
      // The status is not the question a continuation has to answer. A cut-off reply is filed as an error
      // because the model ran out of output room, and the unfinished sentence above that notice is exactly
      // what the reader wants finished; only a row with no words of its own has nothing to go on from. The
      // reason a turn failed lives in `error` and never in the content, so an empty row is a failure
      // rather than a fragment, and asking again is the only thing it can be turned into.
      if (!last.content.trim()) throw ApiError.conflict('That answer has nothing to continue from; ask it again instead.')
      if (last.source === 'import') throw ApiError.conflict('A message restored from a backup cannot be continued.')
      this.continueFrom = last
      reuseId = last.id
    } else {
      if (!message) throw ApiError.badRequest('Write something first.')
      if (message.length > MAX_MESSAGE_CHARS) throw ApiError.badRequest('That message is too long for one turn.')
      // A thread started beside a note remembers which one; a later turn does not re-label it.
      if (conversation && !conversation.noteId && this.originNoteId) await this.store.setConversationNote(conversation.id, this.originNoteId)
      if (!conversation) {
        conversation = await this.store.createConversation(titleFromMessage(message), null, input.ephemeral === true, null, this.originNoteId, input.origin ?? 'chat')
        wasNewConversation = true
        // The route had no id to claim yet, so the lease is taken here: without it a second tab could
        // open a parallel turn on the conversation this one has just made.
        this.runToken = await this.store.claimRun(conversation.id)
        if (this.runToken === null) {
          throw ApiError.conflict('A reply is already being generated in this conversation.')
        }
        titleEvent = { type: 'title', conversationId: conversation.id, title: conversation.title }
      }
      const attached = (input.attachments ?? []).slice(0, MAX_CHAT_ATTACHMENTS)
      // Only the reader's own words are stored. What a file contributes is worked out on every turn,
      // against the model that is actually being used, so a row never claims a picture was shown to a
      // model that cannot see one — and switching models changes what is sent, not what was said.
      await this.store.addMessage({
        conversationId: conversation.id,
        role: 'user',
        content: message,
        attachments: attached,
        // The pins are part of the question, not a setting: stored with it so the transcript can say
        // what this turn was allowed to read after the chips are long gone.
        ...(this.turnScopes.length ? { scopes: this.turnScopes } : {}),
      })
    }
    return { conversation, reuseId, wasNewConversation, titleEvent, continueFrom: this.continueFrom }
  }
}
