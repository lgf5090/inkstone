// @vitest-environment node
// The danger gate planner: confirming must never drop trailing lines, and bracketed paste must stay
// one well-formed unit whenever it contains a dangerous line.

import { describe, expect, it } from 'vitest'
import { planDangerGate } from '../src/client/features/webssh/danger-gate'

describe('planDangerGate', () => {
  it('sends an ordinary multi-line chunk unchanged', () => {
    const data = 'echo a\necho b\n'
    const plan = planDangerGate({ data, typedCommand: '', visibleCommand: '', promptPrefix: '' })
    expect(plan.kind).toBe('send')
    expect(plan.before).toBe(data)
    expect(plan.submittedCommand).toBe('')
  })

  it('keeps every trailing line when a middle line is dangerous', () => {
    const data = 'echo a\nrm -rf /\necho done\n'
    const plan = planDangerGate({
      data,
      typedCommand: 'echo a',
      visibleCommand: 'echo a',
      promptPrefix: '',
    })
    expect(plan.kind).toBe('confirm')
    expect(plan.command).toBe('rm -rf /')
    expect(plan.before + plan.confirmPayload).toBe(data)
    expect(plan.before).toBe('echo a\n')
    expect(plan.confirmPayload).toBe('rm -rf /\necho done\n')
  })

  it('gates a dangerous first line when Enter alone arrives on the tracked prompt line', () => {
    const plan = planDangerGate({ data: '\r', typedCommand: 'rm -rf /', visibleCommand: 'rm -rf /', promptPrefix: '' })
    expect(plan.kind).toBe('confirm')
    expect(plan.command).toBe('rm -rf /')
    expect(plan.before).toBe('')
    expect(plan.confirmPayload).toBe('\r')
    expect(plan.before + plan.confirmPayload).toBe('\r')
  })

  it('keeps a bracketed paste whole and both markers paired on confirm', () => {
    const data = '\x1b[200~rm -rf / && echo x\x1b[201~'
    const plan = planDangerGate({ data, typedCommand: '', visibleCommand: '', promptPrefix: '' })
    expect(plan.kind).toBe('confirm')
    expect(plan.before).toBe('')
    expect(plan.confirmPayload).toBe(data)
    expect(plan.confirmPayload.startsWith('\x1b[200~')).toBe(true)
    expect(plan.confirmPayload.endsWith('\x1b[201~')).toBe(true)
  })

  it('gates a multi-line bracketed paste on its dangerous line and replays it verbatim', () => {
    const data = '\x1b[200~echo first\rrm -rf /\recho tail\r\x1b[201~'
    const plan = planDangerGate({ data, typedCommand: '', visibleCommand: '', promptPrefix: 'sudo ' })
    expect(plan.kind).toBe('confirm')
    expect(plan.command).toBe('rm -rf /')
    expect(plan.before).toBe('')
    expect(plan.confirmPayload).toBe(data)
  })

  it('lets a harmless bracketed paste through untouched', () => {
    const data = '\x1b[200~echo one\recho two\r\x1b[201~'
    const plan = planDangerGate({ data, typedCommand: '', visibleCommand: '', promptPrefix: '' })
    expect(plan.kind).toBe('send')
    expect(plan.before).toBe(data)
  })

  it('handles the last line being dangerous without a trailing newline', () => {
    const data = 'echo a\nrm -rf /'
    const plan = planDangerGate({ data, typedCommand: 'echo a', visibleCommand: 'echo a', promptPrefix: '' })
    expect(plan.kind).toBe('confirm')
    expect(plan.before).toBe('echo a\n')
    expect(plan.confirmPayload).toBe('rm -rf /')
    expect(plan.before + plan.confirmPayload).toBe(data)
  })
})