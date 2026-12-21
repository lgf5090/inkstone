
import type { AssistantMessage, AssistantProtocol, AssistantSource, ChatStreamEvent } from '@shared/assistant'
import type { AssistantConversation } from '@shared/assistant-conversations'
import { type ToolCallRecord, type UpstreamRequest, type UpstreamStopReason } from './upstream'
import type { ResolvedCall, TurnInput } from './assistant-runner-types'
import { AssistantRunnerBase } from './assistant-runner-base'
export abstract class AssistantRunnerChatBase extends AssistantRunnerBase {
  abstract prepareConversation(input: TurnInput, existing: AssistantConversation | null, message: string): Promise<{ conversation: AssistantConversation; reuseId: string | null; wasNewConversation: boolean; titleEvent: ChatStreamEvent | null; continueFrom: AssistantMessage | null }>;
  abstract chat(input: TurnInput): AsyncGenerator<ChatStreamEvent>;
  abstract collectSource(source: AssistantSource): void;
  abstract step(protocol: AssistantProtocol, request: UpstreamRequest, calls: ToolCallRecord[], usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number }): AsyncGenerator<ChatStreamEvent>;
  abstract stepWithFailover(candidates: readonly ResolvedCall[], served: { current: ResolvedCall }, requestFor: (entry: ResolvedCall, apiKey: string, signal: AbortSignal) => UpstreamRequest, calls: ToolCallRecord[], usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number }, preferOnce?: boolean): AsyncGenerator<ChatStreamEvent>;
  abstract attemptSignal(): { signal: AbortSignal, clear: () => void, timedOut: () => boolean };
  abstract rollbackAttempt(sourcesBefore: Set<string>, truncatedBefore: boolean, blockedBefore: UpstreamStopReason | null): void;
}
