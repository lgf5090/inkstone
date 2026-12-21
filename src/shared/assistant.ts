/**
 * Public entry for the assistant's shared data model, its settings shape, and the rules that need no database.
 *
 * Validation here is hand-written rather than schema-generated on purpose: every value that arrives
 * from a client, a backup file or a stored row goes through `normalize*` before it is trusted, and the
 * helpers clamp, enumerate and drop rather than throw, so one bad field cannot turn a saved setting
 * into a 500. This mirrors how `mergeSettings` treats the rest of the app's settings.
 */
export * from './assistant-primitives'
export * from './assistant-providers'
export * from './assistant-models'
export * from './assistant-settings'
export * from './assistant-conversations'
export * from './assistant-attachments'
export * from './assistant-skills'
export * from './assistant-messages'
export * from './assistant-artifacts'
export * from './assistant-effects'
export * from './assistant-tools'
export * from './assistant-mcp'
export * from './assistant-usage'
export * from './assistant-records'
export * from './assistant-search'
export * from './assistant-context'