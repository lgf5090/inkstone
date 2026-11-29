import { describe, expect, it } from 'vitest'
import { errorLogContext } from '../src/worker/lib/errors'

describe('errorLogContext', () => {
  it('keeps diagnosis details without carrying credentials or request bodies', () => {
    const error = new Error('provider https://api.example.org/v1 failed token=secret-value Bearer abc.def')
    error.name = 'ProviderFailure'
    error.stack = 'ProviderFailure: provider https://api.example.org/v1 failed token=secret-value\n at runner'

    const context = errorLogContext(error)
    expect(context.name).toBe('ProviderFailure')
    expect(context.message).toContain('[url]')
    expect(context.message).toContain('[redacted]')
    expect(context.message).not.toContain('secret-value')
    expect(context.stack).toContain('at runner')
    expect(JSON.stringify(context)).not.toContain('secret-value')
  })

  it('bounds an unreadable thrown value', () => {
    const context = errorLogContext('x'.repeat(1_000))
    expect(context.name).toBe('Error')
    expect(context.message).toHaveLength(500)
    expect(context.stack).toBeUndefined()
  })
})
