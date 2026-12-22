import type { TerminalSessionPhase } from './use-terminal-session'

export const PHASE_TONE: Record<TerminalSessionPhase, string> = {
  connecting: 'text-[var(--warning)]',
  open: 'text-[var(--success)]',
  reconnecting: 'text-[var(--warning)]',
  closed: 'text-[var(--text-tertiary)]',
  failed: 'text-[var(--danger)]',
}

export const PHASE_DOT: Record<TerminalSessionPhase, string> = {
  connecting: 'bg-[var(--warning)]',
  open: 'bg-[var(--success)]',
  reconnecting: 'bg-[var(--warning)]',
  closed: 'bg-[var(--text-quaternary)]',
  failed: 'bg-[var(--danger)]',
}