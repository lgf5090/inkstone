export const ASSISTANT_RESEARCH_MAX_QUESTIONS = 4
export const ASSISTANT_RESEARCH_MAX_TOPIC_CHARS = 500
export const ASSISTANT_RESEARCH_MAX_FINDING_CHARS = 20_000
export const ASSISTANT_RESEARCH_MAX_REPORT_CHARS = 100_000

export interface AssistantResearchRun {
  id: string
  topic: string
  conversationId: string | null
  questions: string[]
  findings: string[]
  report: string
  noteId: string | null
  failedStep: number | null
  error: string | null
  updatedAt: number
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function strings(value: unknown, max: number): string[] | null {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value.slice(0, max) : null
}

export function normalizeAssistantResearchRun(value: unknown): AssistantResearchRun | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const id = text(row.id, 64)
  const topic = text(row.topic, ASSISTANT_RESEARCH_MAX_TOPIC_CHARS).trim()
  const questions = strings(row.questions, ASSISTANT_RESEARCH_MAX_QUESTIONS)
  const findings = strings(row.findings, ASSISTANT_RESEARCH_MAX_QUESTIONS)
  if (!id || !topic || !questions || !findings || findings.length > questions.length) return null
  const updatedAt = row.updatedAt
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < 0) return null
  return {
    id,
    topic,
    conversationId: typeof row.conversationId === 'string' ? row.conversationId.slice(0, 64) : null,
    questions: questions.map((entry) => entry.slice(0, 500)),
    findings: questions.map((_, index) => (findings[index] ?? '').slice(0, ASSISTANT_RESEARCH_MAX_FINDING_CHARS)),
    report: text(row.report, ASSISTANT_RESEARCH_MAX_REPORT_CHARS),
    noteId: typeof row.noteId === 'string' ? row.noteId.slice(0, 64) : null,
    failedStep: typeof row.failedStep === 'number' && Number.isInteger(row.failedStep) && row.failedStep >= 0 && row.failedStep <= 6
      ? row.failedStep
      : null,
    error: typeof row.error === 'string' ? row.error.slice(0, 2_000) : null,
    updatedAt,
  }
}
