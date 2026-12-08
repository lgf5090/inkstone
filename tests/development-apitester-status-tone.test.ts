// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  STATUS_BORDER_CLASS,
  STATUS_TEXT_CLASS,
  statusTone,
} from '../src/client/features/development/api-tester/lib/status-tone'

describe('API Tester status tone', () => {
  it('maps each status band to one tone', () => {
    expect(statusTone(0)).toBe('neutral')
    expect(statusTone(null)).toBe('neutral')
    expect(statusTone(undefined)).toBe('neutral')
    expect(statusTone(101)).toBe('neutral')
    expect(statusTone(200)).toBe('success')
    expect(statusTone(204)).toBe('success')
    expect(statusTone(301)).toBe('warning')
    expect(statusTone(304)).toBe('warning')
    expect(statusTone(400)).toBe('danger')
    expect(statusTone(503)).toBe('danger')
  })

  it('gives every tone a text and a border class', () => {
    for (const tone of ['success', 'warning', 'danger', 'neutral'] as const) {
      expect(STATUS_TEXT_CLASS[tone]).toContain('var(--')
      expect(STATUS_BORDER_CLASS[tone]).toContain('var(--')
    }
  })
})
