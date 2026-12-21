/** Shared builders and small helpers used by the assistant tool definition modules. */
import { ToolError, type FieldSpec, type ToolDefinition } from './tool-contract'
import { TaskRefusal } from './store'
export function tool(definition: ToolDefinition): ToolDefinition {
  return definition
}

/** A catalog line: enough to decide whether the tool is worth loading, not the whole description. */
export function firstSentence(text: string): string {
  const sentence = text.split(/(?<=[.!?])\s/)[0] ?? text
  return sentence.length > 180 ? `${sentence.slice(0, 177)}…` : sentence
}

export const localDateField = (description: string, nullable = false): FieldSpec => ({
  type: 'string',
  description: `${description} Local to the reader: YYYY-MM-DD, or YYYY-MM-DDTHH:MM for a time.`,
  maxLength: 32,
  optional: true,
  ...(nullable ? { nullable } : {}),
})

/** A quoted fragment of user text for the approval card, shortened so the card stays readable. */
export function quoted(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/**
 * A store refusal the model can act on.
 *
 * The task store judges a dependency set and a parent before it writes anything, and its reason is a
 * sentence for the reader — "A task cannot wait on itself" — not a stack trace. Left to the generic
 * error path it would surface as a failed tool call with no lesson, and the model would retry the same
 * shape. Every other error still travels untouched.
 */
export async function asToolError<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask()
  } catch (error) {
    if (error instanceof TaskRefusal) throw new ToolError(error.message)
    throw error
  }
}
