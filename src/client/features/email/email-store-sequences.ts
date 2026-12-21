/** Shared request sequence counters and abort controllers for the email store. */
export const emailSequences = {
  overview: 0,
  list: 0,
  message: 0,
  trash: 0,
  stats: 0,
  contacts: 0,
  folders: 0,
  tags: 0,
  searches: 0,
  scheduledActive: 0,
  scheduledHistory: 0,
  structuralMutation: 0,
  listAbort: null as AbortController | null,
  messageAbort: null as AbortController | null,
}
