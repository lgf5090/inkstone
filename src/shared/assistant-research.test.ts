import { describe, expect, it } from 'vitest'
import { normalizeAssistantResearchRun } from './assistant-research'

const run = {
  id: 'research-1', topic: 'A question', conversationId: 'c1', questions: ['One?', 'Two?'],
  findings: ['First'], report: '', noteId: null, failedStep: null, error: null, updatedAt: 10,
}

describe('research run contract', () => {
  it('normalizes a partial run and caps paid work', () => {
    expect(normalizeAssistantResearchRun(run)).toEqual({ ...run, findings: ['First', ''] })
    expect(normalizeAssistantResearchRun({ ...run, questions: ['1', '2', '3', '4', '5'], findings: [] })?.questions).toHaveLength(4)
  })

  it('rejects malformed or oversized identities', () => {
    expect(normalizeAssistantResearchRun({ ...run, topic: '' })).toBeNull()
    expect(normalizeAssistantResearchRun({ ...run, findings: ['a', 'b', 'c'] })).toBeNull()
    expect(normalizeAssistantResearchRun({ ...run, updatedAt: Number.NaN })).toBeNull()
    expect(normalizeAssistantResearchRun(null)).toBeNull()
  })
})
