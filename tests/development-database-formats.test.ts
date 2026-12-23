// @vitest-environment jsdom
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { toHtmlTable, toJsonLines, toMarkdown, toXml, toXlsxBytes } from '../src/client/features/development/database/export-utils'
import { parseJsonArrayText, parseXlsxBytes, readImportFile } from '../src/client/features/development/database/import-formats'

describe('database export formats', () => {
  it('escapes XML, HTML, JSONL and Markdown output', () => {
    const columns = ['id', 'name']
    const rows = [[1, '<a & "b">'], [2, null]]
    expect(toXml('courses', columns, rows)).toContain('&lt;a &amp; &quot;b&quot;&gt;')
    expect(toHtmlTable('courses', columns, rows)).toContain('<th>id</th>')
    expect(toJsonLines(columns, rows)).toBe('{"id":1,"name":"<a & \\"b\\">"}\n{"id":2,"name":null}\n')
    expect(toMarkdown(columns, rows)).toContain('| 1 | <a & "b"> |')
  })

  it('builds a readable XLSX workbook', () => {
    const bytes = toXlsxBytes(['id', 'name'], [[1, 'Alice'], [2, null]])
    const files = unzipSync(bytes)
    expect(Object.keys(files)).toContain('xl/worksheets/sheet1.xml')
    const parsed = parseXlsxBytes(bytes)
    expect(parsed.headers).toEqual(['id', 'name'])
    expect(parsed.rows).toEqual([['1', 'Alice'], ['2', '']])
  })
})

describe('database import formats', () => {
  it('imports JSON object arrays and row arrays', () => {
    expect(parseJsonArrayText('[{"id":1,"meta":{"a":2}},{"id":2,"name":"x"}]')).toEqual({
      headers: ['id', 'meta', 'name'],
      rows: [['1', '{"a":2}', ''], ['2', '', 'x']],
      delimiter: ',',
    })
    expect(parseJsonArrayText('[[1,2],[3,4]]', { hasHeader: true }).headers).toEqual(['1', '2'])
  })

  it('reads UTF-16LE and JSON files', async () => {
    const text = 'id\tname\r\n1\tAlice\r\n'
    const bytes = new Uint8Array(2 + text.length * 2)
    bytes[0] = 0xff
    bytes[1] = 0xfe
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      bytes[2 + index * 2] = code & 0xff
      bytes[3 + index * 2] = code >> 8
    }
    const file = new File([bytes], 'rows.tsv')
    const parsed = await readImportFile(file, { encoding: 'auto' })
    expect(parsed.headers).toEqual(['id', 'name'])
    expect(parsed.rows).toEqual([['1', 'Alice']])
    const json = new File(['[{"id":1}]'], 'rows.json')
    expect((await readImportFile(json)).rows).toEqual([['1']])
  })
})