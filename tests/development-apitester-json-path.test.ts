import { describe, expect, it } from 'vitest'
import { readJsonPath } from '../src/client/features/development/api-tester/lib/json-path'

const BODY = {
  data: {
    items: [
      { id: 7, name: 'first' },
      { id: 9, name: 'second' },
    ],
    total: 2,
  },
  'odd-key': true,
}

describe('API Tester JSON path', () => {
  it('reads dotted keys with or without a leading $', () => {
    expect(readJsonPath(BODY, '$.data.total')).toEqual({ value: 2, found: true, many: false })
    expect(readJsonPath(BODY, 'data.total').value).toBe(2)
  })

  it('reads array indexes and bracket keys', () => {
    expect(readJsonPath(BODY, '$.data.items[1].name').value).toBe('second')
    expect(readJsonPath(BODY, '$.odd-key').value).toBe(true)
  })

  it('collects every match of a wildcard into an array', () => {
    expect(readJsonPath(BODY, '$.data.items[*].id')).toEqual({ value: [7, 9], found: true, many: true })
    expect(readJsonPath(BODY, '$.data.items.*.name').value).toEqual(['first', 'second'])
  })

  it('reports a path that this response does not have', () => {
    expect(readJsonPath(BODY, '$.data.missing')).toEqual({ value: undefined, found: false, many: false })
    expect(readJsonPath(BODY, '$.data.items[5]').found).toBe(false)
  })

  it('rejects a path it cannot read', () => {
    expect(() => readJsonPath(BODY, '$.data..total')).toThrow(SyntaxError)
    expect(() => readJsonPath(BODY, '$')).toThrow(SyntaxError)
    expect(() => readJsonPath(BODY, 'data[something]')).toThrow(SyntaxError)
  })
})
