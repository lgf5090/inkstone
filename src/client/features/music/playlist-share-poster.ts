/** Generate a standalone SVG share poster with a scannable QR code from the installed `uqr` package. */
import { encode } from 'uqr'

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function buildPlaylistSharePosterSvg(input: {
  title: string
  description: string
  url: string
  qrLabel?: string
}): string {
  const qr = encode(input.url, { ecc: 'M', border: 1 })
  const modules = qr.data.length
  const cell = 6
  const qrSize = modules * cell
  const scale = 420
  const title = input.title.trim().slice(0, 80) || 'Playlist'
  const description = input.description.trim().slice(0, 160)
  const cells: string[] = []
  for (let row = 0; row < modules; row += 1) {
    for (let column = 0; column < modules; column += 1) {
      if (!qr.data[row]?.[column]) continue
      cells.push(`<rect x="${column * cell}" y="${row * cell}" width="${cell}" height="${cell}" />`)
    }
  }
  const qrMarkup = `<g fill="#111827" transform="translate(${(scale - qrSize) / 2}, 240)">${cells.join('')}</g>`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${scale}" height="620" viewBox="0 0 ${scale} 620" role="img" aria-label="${escapeXml(title)}">`,
    '<rect width="420" height="620" fill="#f8fafc" />',
    `<text x="210" y="72" text-anchor="middle" font-family="system-ui, sans-serif" font-size="26" font-weight="700" fill="#111827">${escapeXml(title)}</text>`,
    description
      ? `<text x="210" y="108" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#4b5563">${escapeXml(description)}</text>`
      : '',
    `<rect x="60" y="230" width="300" height="300" rx="12" fill="#ffffff" stroke="#e5e7eb" />`,
    qrMarkup,
    `<text x="210" y="568" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#4b5563">${escapeXml(input.qrLabel ?? 'Scan to listen')}</text>`,
    `<text x="210" y="594" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#6b7280">${escapeXml(input.url)}</text>`,
    '</svg>',
  ].filter(Boolean).join('')
}
