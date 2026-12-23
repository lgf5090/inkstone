import { utf8ByteLength } from '@shared/text-utils'
import { downloadBlob, jsonRowObject } from './export-utils'

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
}

export interface ExportSink {
  readonly bytesWritten: number
  readonly direct: boolean
  write(chunk: string): Promise<void>
  close(filenameOverride?: string): Promise<void>
  abort(): Promise<void>
}

class BlobExportSink implements ExportSink {
  readonly direct = false
  readonly chunks: string[] = []
  bytesWritten = 0
  private finished = false

  constructor(
    private readonly filename: string,
    private readonly mime: string,
  ) {}

  async write(chunk: string): Promise<void> {
    if (!chunk) return
    this.chunks.push(chunk)
    this.bytesWritten += utf8ByteLength(chunk)
  }

  async close(filenameOverride?: string): Promise<void> {
    if (this.finished) return
    this.finished = true
    downloadBlob(filenameOverride ?? this.filename, new Blob(this.chunks, { type: this.mime }))
  }

  async abort(): Promise<void> {
    this.finished = true
    this.chunks.length = 0
  }
}

class DirectExportSink implements ExportSink {
  readonly direct = true
  bytesWritten = 0
  private finished = false

  constructor(private readonly writable: FileSystemWritableFileStream) {}

  async write(chunk: string): Promise<void> {
    if (!chunk) return
    this.bytesWritten += utf8ByteLength(chunk)
    await this.writable.write(chunk)
  }

  async close(): Promise<void> {
    if (this.finished) return
    this.finished = true
    await this.writable.close()
  }

  async abort(): Promise<void> {
    if (this.finished) return
    this.finished = true
    try {
      await this.writable.abort()
    } catch (error) {
      console.warn('[inkstone] database export stream could not be aborted', error)
    }
  }
}

export async function createExportSink(filename: string, mime: string): Promise<ExportSink | null> {
  const picker = typeof window === 'undefined'
    ? undefined
    : (window as SavePickerWindow).showSaveFilePicker
  if (typeof picker === 'function') {
    try {
      const handle = await picker.call(window, { suggestedName: filename })
      const writable = await handle.createWritable()
      return new DirectExportSink(writable)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return null
      console.warn('[inkstone] database export picker is unavailable; using a download instead', error)
    }
  }
  return new BlobExportSink(filename, mime)
}

export class JsonStreamEncoder {
  private first = true

  write(columns: string[], rows: unknown[][]): string {
    if (rows.length === 0) return ''
    const items = rows.map((row) => {
      const pretty = JSON.stringify(jsonRowObject(columns, row), null, 2).split('\n').map((line) => `  ${line}`).join('\n')
      return pretty
    }).join(',\n')
    const chunk = `${this.first ? '[\n' : ',\n'}${items}`
    this.first = false
    return chunk
  }

  finish(): string {
    return this.first ? '[]' : '\n]\n'
  }
}