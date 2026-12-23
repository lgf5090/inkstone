import { describe, expect, it } from 'vitest'
import { INKSTONE_BLOB_KEY } from '../src/shared/development/database/types'
import { renderCellValue } from '../src/client/features/development/database/ResultGrid'

describe('renderCellValue BLOB display', () => {
  it('subtracts base64 padding from the byte count', () => {
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: 'AQID' }).text).toBe('[BLOB 3 bytes]')
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: 'AAEC/w==' }).text).toBe('[BLOB 4 bytes]')
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: 'AP8=' }).text).toBe('[BLOB 2 bytes]')
  })

  it('falls back to a generic marker for malformed BLOB payloads', () => {
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: 'not base64' }).text).toBe('[BLOB]')
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: 42 }).text).toBe('[BLOB]')
    expect(renderCellValue({ [INKSTONE_BLOB_KEY]: null }).text).toBe('[BLOB]')
  })
})