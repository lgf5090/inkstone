import { strFromU8, unzipSync } from 'fflate'
import { CsvParseError, MAX_CSV_CELLS, MAX_CSV_COLUMNS, MAX_CSV_ROWS, parseCsv, type ParsedCsv } from './csv-parse'

export type ImportEncoding = 'auto' | 'utf-8' | 'utf-16le' | 'gbk'

export interface ImportFileOptions {
  encoding?: ImportEncoding
  hasHeader?: boolean
  delimiter?: string
}

export const IMPORT_FILE_MAX_BYTES = 1024 * 1024

function decodeBytes(bytes: Uint8Array, encoding: ImportEncoding): string {
  if (encoding === 'auto') {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) throw new CsvParseError('unsupported_encoding', 'Big-endian UTF-16 is not supported; save the file as UTF-8', 'invalid', 1, 1)
    encoding = 'utf-8'
  }
  if (encoding === 'utf-8') {
    if (bytes.includes(0)) throw new CsvParseError('unsupported_encoding', 'The file contains NUL bytes and is not UTF-8 text', 'invalid', 1, 1)
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    } catch {
      throw new CsvParseError('invalid_encoding', 'The file is not valid UTF-8; choose another encoding before importing', 'invalid', 1, 1)
    }
  }
  const decoder = new TextDecoder(encoding, { fatal: true })
  try {
    return decoder.decode(bytes)
  } catch {
    throw new CsvParseError('invalid_encoding', `The file is not valid ${encoding.toUpperCase()} text`, 'invalid', 1, 1)
  }
}

function columnIndexFromRef(ref: string): number {
  const letters = ref.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? 'A'
  let value = 0
  for (const character of letters) value = value * 26 + (character.charCodeAt(0) - 64)
  return value - 1
}

function parseXmlDocument(text: string): Document {
  if (typeof DOMParser === 'undefined') throw new CsvParseError('invalid_format', 'XLSX parsing requires a browser XML parser', 'invalid')
  const document = new DOMParser().parseFromString(text, 'application/xml')
  if (document.querySelector('parsererror')) throw new CsvParseError('invalid_format', 'The XLSX workbook contains invalid XML', 'invalid')
  return document
}

export function parseXlsxBytes(bytes: Uint8Array, options: Pick<ImportFileOptions, 'hasHeader'> = {}): ParsedCsv {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new CsvParseError('invalid_format', 'The file is not a valid XLSX workbook', 'invalid')
  }
  const sheetPath = Object.keys(files).filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path)).sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))[0]
  if (!sheetPath) throw new CsvParseError('invalid_format', 'The XLSX workbook has no worksheet', 'invalid')
  const sharedStrings: string[] = []
  const sharedBytes = files['xl/sharedStrings.xml']
  if (sharedBytes) {
    const shared = parseXmlDocument(strFromU8(sharedBytes))
    for (const item of Array.from(shared.getElementsByTagName('si'))) {
      sharedStrings.push(Array.from(item.getElementsByTagName('t')).map((node) => node.textContent ?? '').join(''))
    }
  }
  const sheet = parseXmlDocument(strFromU8(files[sheetPath]!))
  const records: string[][] = []
  let maxColumns = 0
  for (const rowNode of Array.from(sheet.getElementsByTagName('row'))) {
    const row: string[] = []
    for (const cell of Array.from(rowNode.getElementsByTagName('c'))) {
      const index = Math.max(0, columnIndexFromRef(cell.getAttribute('r') ?? 'A1'))
      if (index >= MAX_CSV_COLUMNS) throw new CsvParseError('too_many_columns', `The import exceeds the ${MAX_CSV_COLUMNS}-column limit`, 'too-large')
      const type = cell.getAttribute('t')
      let value = ''
      if (type === 'inlineStr') {
        value = Array.from(cell.getElementsByTagName('t')).map((node) => node.textContent ?? '').join('')
      } else {
        const raw = cell.getElementsByTagName('v')[0]?.textContent ?? ''
        if (type === 's') value = sharedStrings[Number(raw)] ?? ''
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
        else value = raw
      }
      row[index] = value
    }
    records.push(Array.from({ length: row.length }, (_, index) => row[index] ?? ''))
    maxColumns = Math.max(maxColumns, row.length)
    if (records.length > MAX_CSV_ROWS + 1) throw new CsvParseError('too_many_rows', `The import exceeds the ${MAX_CSV_ROWS}-row limit`, 'too-large')
  }
  if (records.length * Math.max(1, maxColumns) > MAX_CSV_CELLS) {
    throw new CsvParseError('too_many_cells', `The import exceeds the ${MAX_CSV_CELLS}-cell limit`, 'too-large')
  }
  const hasHeader = options.hasHeader ?? true
  const width = Math.max(0, ...records.map((row) => row.length))
  const normalized = records.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? ''))
  const headers = hasHeader ? (normalized.shift() ?? []) : Array.from({ length: width }, (_, index) => `column_${index + 1}`)
  return { headers, rows: normalized, delimiter: '\t' }
}

export function parseJsonArrayText(text: string, options: Pick<ImportFileOptions, 'hasHeader'> = {}): ParsedCsv {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new CsvParseError('invalid_format', 'The file is not valid JSON', 'invalid')
  }
  if (!Array.isArray(parsed)) throw new CsvParseError('invalid_format', 'JSON import requires a top-level array of objects or rows', 'invalid')
  if (parsed.length > MAX_CSV_ROWS) throw new CsvParseError('too_many_rows', `The import exceeds the ${MAX_CSV_ROWS}-row limit`, 'too-large')
  const headers: string[] = []
  const hasHeader = options.hasHeader ?? true
  const records: string[][] = []
  if (parsed.length > 0 && Array.isArray(parsed[0])) {
    const width = Math.max(...parsed.map((row) => (Array.isArray(row) ? row.length : 0)))
    if (width > MAX_CSV_COLUMNS) throw new CsvParseError('too_many_columns', `The import exceeds the ${MAX_CSV_COLUMNS}-column limit`, 'too-large')
    headers.push(...Array.from({ length: width }, (_, index) => `column_${index + 1}`))
    for (const row of parsed) {
      if (!Array.isArray(row)) throw new CsvParseError('invalid_format', 'JSON rows must share the same shape', 'invalid')
      records.push(Array.from({ length: width }, (_, index) => jsonCellToText(row[index])))
    }
    if (hasHeader && records.length > 0) {
      return { headers: records[0]!.map((cell, index) => cell || `column_${index + 1}`), rows: records.slice(1), delimiter: ',' }
    }
    return { headers, rows: records, delimiter: ',' }
  }
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new CsvParseError('invalid_format', 'JSON import requires objects or arrays', 'invalid')
    for (const key of Object.keys(item as Record<string, unknown>)) if (!headers.includes(key)) headers.push(key)
  }
  if (headers.length > MAX_CSV_COLUMNS) throw new CsvParseError('too_many_columns', `The import exceeds the ${MAX_CSV_COLUMNS}-column limit`, 'too-large')
  for (const item of parsed) {
    const object = item as Record<string, unknown>
    records.push(headers.map((key) => jsonCellToText(object[key])))
  }
  if (records.length * headers.length > MAX_CSV_CELLS) throw new CsvParseError('too_many_cells', `The import exceeds the ${MAX_CSV_CELLS}-cell limit`, 'too-large')
  return { headers, rows: records, delimiter: ',' }
}

function jsonCellToText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

export async function readImportFile(file: File, options: ImportFileOptions = {}): Promise<ParsedCsv> {
  if (file.size > IMPORT_FILE_MAX_BYTES) {
    throw new CsvParseError('file_too_large', `The import file exceeds the ${IMPORT_FILE_MAX_BYTES / (1024 * 1024)} MiB limit`, 'too-large')
  }
  const name = file.name.toLowerCase()
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (name.endsWith('.xlsx')) return parseXlsxBytes(bytes, options)
  const text = decodeBytes(bytes, options.encoding ?? 'auto')
  if (name.endsWith('.json')) return parseJsonArrayText(text, options)
  const delimiter = options.delimiter ?? (name.endsWith('.tsv') ? '\t' : undefined)
  return parseCsv(text, { hasHeader: options.hasHeader, delimiter })
}