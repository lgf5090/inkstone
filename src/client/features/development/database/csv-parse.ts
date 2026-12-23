export interface ParsedCsv {
  headers: string[]
  rows: string[][]
  delimiter: string
}

export interface ParseCsvOptions {
  delimiter?: string
  hasHeader?: boolean
  emptyLines?: 'skip' | 'error'
  maxRows?: number
  maxCells?: number
  maxColumns?: number
  maxCellChars?: number
}

export type CsvParseErrorKind = 'invalid' | 'too-large'
export type CsvParseErrorCode =
  | 'unclosed_quote'
  | 'character_after_quote'
  | 'quote_in_unquoted_field'
  | 'column_count'
  | 'empty_line'
  | 'invalid_delimiter'
  | 'too_many_rows'
  | 'too_many_cells'
  | 'too_many_columns'
  | 'cell_too_large'
  | 'record_too_large'
  | 'file_too_large'
  | 'unsupported_encoding'
  | 'invalid_encoding'
  | 'invalid_format'

export class CsvParseError extends Error {
  constructor(
    readonly code: CsvParseErrorCode,
    message: string,
    readonly kind: CsvParseErrorKind,
    readonly line?: number,
    readonly column?: number,
  ) {
    super(line === undefined ? message : `${message} at line ${line}, column ${column ?? 1}`)
    this.name = 'CsvParseError'
  }
}

export const MAX_CSV_FILE_BYTES = 1024 * 1024
export const MAX_CSV_ROWS = 5000
export const MAX_CSV_COLUMNS = 1000
export const MAX_CSV_CELLS = 100_000
export const MAX_CSV_CELL_CHARS = 100_000
export const MAX_CSV_RECORD_CHARS = 120_000

const DELIMITERS = [',', ';', '\t'] as const

function detectDelimiter(text: string): string {
  const counts = new Map<string, number>(DELIMITERS.map((delimiter) => [delimiter, 0]))
  let quoted = false
  let fieldStart = true
  let recordStarted = false

  for (let index = 0; index < text.length; index++) {
    const character = text[index]!
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') index++
        else {
          quoted = false
        }
      }
      continue
    }
    if (character === '"' && fieldStart) {
      quoted = true
      fieldStart = false
      recordStarted = true
      continue
    }
    if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index++
      if (recordStarted) break
      fieldStart = true
      continue
    }
    recordStarted = true
    if (counts.has(character)) {
      counts.set(character, (counts.get(character) ?? 0) + 1)
      fieldStart = true
    } else {
      fieldStart = false
    }
  }

  let delimiter = ','
  let highest = 0
  for (const candidate of DELIMITERS) {
    const count = counts.get(candidate) ?? 0
    if (count > highest) {
      delimiter = candidate
      highest = count
    }
  }
  return delimiter
}

export function parseCsv(text: string, options: ParseCsvOptions = {}): ParsedCsv {
  const source = text.replace(/^\uFEFF/, '')
  const delimiter = options.delimiter ?? detectDelimiter(source)
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\r' || delimiter === '\n') {
    throw new CsvParseError('invalid_delimiter', 'The CSV delimiter must be one non-quote, non-newline character', 'invalid', 1, 1)
  }

  const hasHeader = options.hasHeader ?? true
  const emptyLines = options.emptyLines ?? 'skip'
  const maxRows = options.maxRows ?? MAX_CSV_ROWS
  const maxCells = options.maxCells ?? MAX_CSV_CELLS
  const maxColumns = options.maxColumns ?? MAX_CSV_COLUMNS
  const maxCellChars = options.maxCellChars ?? MAX_CSV_CELL_CHARS
  const records: string[][] = []
  let expectedColumns: number | null = null
  let dataRows = 0
  let cells = 0
  let row: string[] = []
  let field = ''
  let state: 'start' | 'unquoted' | 'quoted' | 'after-quote' = 'start'
  let line = 1
  let column = 1
  let rowLine = 1
  let fieldLine = 1
  let fieldColumn = 1
  let quoteLine = 1
  let quoteColumn = 1
  let recordStarted = false
  let recordChars = 0

  const countRecordCharacters = (count: number): void => {
    recordChars += count
    if (recordChars > MAX_CSV_RECORD_CHARS) {
      throw new CsvParseError('record_too_large', `A CSV record exceeds ${MAX_CSV_RECORD_CHARS} characters`, 'too-large', rowLine, 1)
    }
  }

  const append = (value: string): void => {
    field += value
    countRecordCharacters(value.length)
    if (field.length > maxCellChars) {
      throw new CsvParseError('cell_too_large', `A CSV cell exceeds ${maxCellChars} characters`, 'too-large', fieldLine, fieldColumn)
    }
  }

  const pushField = (): void => {
    if (row.length >= maxColumns) {
      throw new CsvParseError('too_many_columns', `A CSV record exceeds ${maxColumns} columns`, 'too-large', fieldLine, fieldColumn)
    }
    cells++
    if (cells > maxCells) {
      throw new CsvParseError('too_many_cells', `The CSV file exceeds ${maxCells} cells`, 'too-large', fieldLine, fieldColumn)
    }
    row.push(field)
    field = ''
  }

  const resetRecord = (): void => {
    row = []
    field = ''
    state = 'start'
    recordStarted = false
    recordChars = 0
  }

  const finishRecord = (): void => {
    if (!recordStarted) {
      if (emptyLines === 'error') {
        throw new CsvParseError('empty_line', 'Blank lines are not allowed', 'invalid', rowLine, 1)
      }
      resetRecord()
      return
    }
    pushField()
    if (expectedColumns === null) expectedColumns = row.length
    else if (row.length !== expectedColumns) {
      throw new CsvParseError(
        'column_count',
        `Expected ${expectedColumns} columns, found ${row.length}`,
        'invalid',
        rowLine,
        Math.min(row.length, expectedColumns) + 1,
      )
    }
    const isHeader = hasHeader && records.length === 0
    if (!isHeader) {
      if (dataRows >= maxRows) {
        throw new CsvParseError('too_many_rows', `The CSV file exceeds ${maxRows} data rows`, 'too-large', rowLine, 1)
      }
      dataRows++
    }
    records.push(row)
    resetRecord()
  }

  for (let index = 0; index < source.length; index++) {
    const character = source[index]!
    if (state === 'quoted') {
      if (character === '"') {
        if (source[index + 1] === '"') {
          append('"')
          index++
          column += 2
        } else {
          state = 'after-quote'
          column++
        }
      } else if (character === '\r' || character === '\n') {
        if (character === '\r' && source[index + 1] === '\n') {
          append('\r\n')
          index++
        } else {
          append(character)
        }
        line++
        column = 1
      } else {
        append(character)
        column++
      }
      continue
    }

    if (state === 'after-quote') {
      if (character === delimiter) {
        pushField()
        state = 'start'
        column++
        fieldLine = line
        fieldColumn = column
        recordStarted = true
        countRecordCharacters(1)
      } else if (character === '\r' || character === '\n') {
        finishRecord()
        if (character === '\r' && source[index + 1] === '\n') index++
        line++
        column = 1
        rowLine = line
        fieldLine = line
        fieldColumn = 1
      } else {
        throw new CsvParseError('character_after_quote', 'Unexpected character after a closing quote', 'invalid', line, column)
      }
      continue
    }

    if (character === delimiter) {
      pushField()
      state = 'start'
      column++
      fieldLine = line
      fieldColumn = column
      recordStarted = true
      countRecordCharacters(1)
    } else if (character === '\r' || character === '\n') {
      finishRecord()
      if (character === '\r' && source[index + 1] === '\n') index++
      line++
      column = 1
      rowLine = line
      fieldLine = line
      fieldColumn = 1
    } else if (character === '"') {
      if (state === 'unquoted') {
        throw new CsvParseError('quote_in_unquoted_field', 'A quote cannot appear inside an unquoted field', 'invalid', line, column)
      }
      state = 'quoted'
      quoteLine = line
      quoteColumn = column
      recordStarted = true
      column++
    } else {
      append(character)
      state = 'unquoted'
      recordStarted = true
      column++
    }
  }

  if (state === 'quoted') {
    throw new CsvParseError('unclosed_quote', 'Unclosed quoted field', 'invalid', quoteLine, quoteColumn)
  }
  if (recordStarted) finishRecord()

  const headers = hasHeader
    ? (records.shift() ?? [])
    : (records[0] ?? []).map((_, index) => `column_${index + 1}`)
  return { headers, rows: records, delimiter }
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

export async function readCsvFile(file: File): Promise<string> {
  if (file.size > MAX_CSV_FILE_BYTES) {
    throw new CsvParseError('file_too_large', `The CSV file exceeds the ${MAX_CSV_FILE_BYTES / (1024 * 1024)} MiB limit`, 'too-large')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength > MAX_CSV_FILE_BYTES) {
    throw new CsvParseError('file_too_large', `The CSV file exceeds the ${MAX_CSV_FILE_BYTES / (1024 * 1024)} MiB limit`, 'too-large')
  }
  if (startsWithBytes(bytes, [0x00, 0x00, 0xfe, 0xff]) || startsWithBytes(bytes, [0xff, 0xfe, 0x00, 0x00])) {
    throw new CsvParseError('unsupported_encoding', 'UTF-32 CSV files are not supported; save the file as UTF-8', 'invalid', 1, 1)
  }
  if (startsWithBytes(bytes, [0xff, 0xfe]) || startsWithBytes(bytes, [0xfe, 0xff])) {
    throw new CsvParseError('unsupported_encoding', 'UTF-16 CSV files are not supported; save the file as UTF-8', 'invalid', 1, 1)
  }
  if (startsWithBytes(bytes, [0x2b, 0x2f, 0x76]) && [0x38, 0x39, 0x2b, 0x2f].includes(bytes[3]!)) {
    throw new CsvParseError('unsupported_encoding', 'UTF-7 CSV files are not supported; save the file as UTF-8', 'invalid', 1, 1)
  }
  if (bytes.includes(0)) {
    throw new CsvParseError('unsupported_encoding', 'The file contains NUL bytes and is not UTF-8 CSV text; save it as UTF-8', 'invalid', 1, 1)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new CsvParseError('invalid_encoding', 'The file is not valid UTF-8; save it as UTF-8 before importing', 'invalid', 1, 1)
  }
}

export function inferColumnType(values: string[]): 'INTEGER' | 'REAL' | 'TEXT' {
  const present = values.filter((value) => value !== '').slice(0, 200)
  if (present.length === 0) return 'TEXT'
  if (present.every((value) => /^[+-]?\d+$/.test(value.trim()))) return 'INTEGER'
  if (present.every((value) => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value.trim()))) return 'REAL'
  return 'TEXT'
}
