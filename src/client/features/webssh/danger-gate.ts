/**
 * Pure planning for the local danger gate: given one input chunk that submits at least one line,
 * decide whether the whole chunk may go to the shell or which bytes must wait for confirmation.
 *
 * Two invariants hold for every plan:
 * - `before + confirmPayload === data` (in the same order), so confirming never drops lines that
 *   followed the dangerous one and cancelling never leaves half a line behind;
 * - bracketed paste stays a single unit: a paste containing a dangerous line sends nothing until the
 *   reader confirms, then replays the original bytes with both `\x1b[200~` and `\x1b[201~` intact.
 */
import { assessInput, type CommandRiskMatch, type CommandRiskResult } from './command-risk'

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const LINE_BREAK = /(\r\n|\r|\n)/

const SAFE: CommandRiskResult = { level: 'safe', matches: [] }

export interface DangerGateInput {
  data: string
  /** Prompt line after applying the non-newline prefix of `data`, used for ordinary typing. */
  typedCommand: string
  /** The prompt line as the terminal renders it; may carry a command recalled from history. */
  visibleCommand: string
  /** Prompt line before this chunk, used to rebuild the first line of a bracketed paste. */
  promptPrefix: string
  alternateScreen?: boolean
}

export interface DangerGatePlan {
  kind: 'send' | 'confirm'
  /** Bytes that may be sent immediately. */
  before: string
  /** Bytes released only after the reader approves the dangerous line. */
  confirmPayload: string
  /** Dangerous line shown in the dialog; empty for a send plan. */
  command: string
  matches: CommandRiskMatch[]
  risk: CommandRiskResult
  /** First submitted line, for cwd and last-command tracking. */
  submittedCommand: string
}

function sendPlan(data: string, submittedCommand: string): DangerGatePlan {
  return {
    kind: 'send',
    before: data,
    confirmPayload: '',
    command: '',
    matches: [],
    risk: SAFE,
    submittedCommand,
  }
}

function pickCommand(typedCommand: string, visibleCommand: string): string {
  return visibleCommand.length >= typedCommand.length ? visibleCommand : typedCommand
}

export function isBracketedPaste(data: string): boolean {
  return data.includes(PASTE_START) || data.includes(PASTE_END)
}

export function planDangerGate(input: DangerGateInput): DangerGatePlan {
  const data = input.data
  if (input.alternateScreen) return sendPlan(data, '')

  if (isBracketedPaste(data)) {
    const inner = data.split(PASTE_START).join('').split(PASTE_END).join('')
    const body = inner.replace(/\r\n?/g, '\n').split('\n')
    const firstLine = input.promptPrefix + body[0]
    const assessment = assessInput([firstLine, ...body.slice(1)].join('\n'))
    const dangerous = assessment.dangerousLines[0]
    const submitted = body.length > 1 ? firstLine.trim() : ''
    if (!dangerous) return sendPlan(data, submitted)
    return {
      kind: 'confirm',
      before: '',
      confirmPayload: data,
      command: dangerous.command,
      matches: dangerous.risk.matches,
      risk: dangerous.risk,
      submittedCommand: submitted,
    }
  }

  if (!/[\r\n]/.test(data)) return sendPlan(data, '')

  const pieces = data.split(LINE_BREAK)
  const rawLines = pieces.filter((_, index) => index % 2 === 0)
  const command = pickCommand(input.typedCommand, input.visibleCommand)
  const assessment = assessInput([command, ...rawLines.slice(1)].join('\n'))
  const dangerous = assessment.dangerousLines[0]
  if (!dangerous) return sendPlan(data, command)
  const index = dangerous.lineNumber - 1
  return {
    kind: 'confirm',
    before: index === 0 ? '' : pieces.slice(0, index * 2).join(''),
    confirmPayload: index === 0 ? data : pieces.slice(index * 2).join(''),
    command: dangerous.command,
    matches: dangerous.risk.matches,
    risk: dangerous.risk,
    submittedCommand: command,
  }
}