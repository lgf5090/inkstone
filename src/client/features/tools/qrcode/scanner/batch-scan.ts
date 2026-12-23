import { preprocessImageToCanvas, scanCanvas, type PreprocessOptions } from './scan-pipeline'

export interface BatchScanRow {
  filename: string
  text: string
  status: 'found' | 'not_found' | 'error'
}

/** Loads an image file in an isolated object URL and decodes the first QR code found. */
export async function scanImageFile(file: File, opts: PreprocessOptions): Promise<string | null> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('image decode failed'))
      image.src = url
    })
    const canvas = preprocessImageToCanvas(img, opts)
    const result = await scanCanvas(canvas)
    return result?.text ?? null
  } finally {
    URL.revokeObjectURL(url)
  }
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

/** Serializes batch scan rows as an Excel-friendly UTF-8 CSV. */
export function batchScanToCsv(rows: BatchScanRow[]): string {
  const lines = [['filename', 'status', 'content'].join(',')]
  for (const row of rows) {
    lines.push([csvCell(row.filename), row.status, csvCell(row.text)].join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}