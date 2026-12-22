import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate'

const CHAPTER_HEADING = /^\s*(\u7b2c[0-9\u96f6\u3007\u4e00\u4e8c\u4e24\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u4e07\u58f9\u8d30\u53c1\u8086\u4f0d\u9646\u7396\u8d1f\u516b\u7396\u62fe\u4f70\u4edf]+(?:\u7ae0|\u56de|\u8282|\u5377)[^\n]*)$/gm
const FALLBACK_CHAPTER_CHARS = 20_000
const CHAPTER_PREFIX = String.fromCharCode(0x7b2c)
const CHAPTER_SUFFIX = String.fromCharCode(0x7ae0)

export interface TextChapter {
  title: string
  body: string
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]!)
}

export function decodeBookText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/**
 * Split a text book into chapters lazily. The EPUB builder consumes one chapter at a time, so a long
 * novel never has every chapter's markup in memory at once.
 */
function* iterateChapters(text: string): Generator<TextChapter> {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!normalized) return
  const headings = [...normalized.matchAll(CHAPTER_HEADING)]
  if (headings.length < 2) {
    let count = 0
    for (let at = 0; at < normalized.length; at += FALLBACK_CHAPTER_CHARS) {
      count += 1
      yield { title: `${CHAPTER_PREFIX}${count}${CHAPTER_SUFFIX}`, body: normalized.slice(at, at + FALLBACK_CHAPTER_CHARS) }
    }
    return
  }
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]!
    const start = (heading.index ?? 0) + heading[0].length
    const end = headings[index + 1]?.index ?? normalized.length
    yield { title: heading[0].trim(), body: normalized.slice(start, end).trim() }
  }
}

export function splitTextChapters(text: string): TextChapter[] {
  return [...iterateChapters(text)]
}

function chapterDocument(chapter: TextChapter): Uint8Array {
  const paragraphs = chapter.body.split('\n').map((line) => `<p>${escapeXml(line)}</p>`).join('')
  return strToU8(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(chapter.title)}</title></head><body><h1>${escapeXml(chapter.title)}</h1>${paragraphs}</body></html>`)
}

interface ZipBuilder {
  add: (name: string, data: Uint8Array, store?: boolean) => void
  finish: () => Promise<Uint8Array>
}

/** A streaming zip: each chapter is deflated as it is produced and its source can then be released. */
function zipBuilder(): ZipBuilder {
  const parts: Uint8Array[] = []
  let settled = false
  const zip = new Zip()
  const done = new Promise<Uint8Array>((resolve, reject) => {
    zip.ondata = (error, chunk, final) => {
      if (error) {
        if (!settled) {
          settled = true
          reject(error)
        }
        return
      }
      parts.push(chunk)
      if (final && !settled) {
        settled = true
        const size = parts.reduce((sum, one) => sum + one.length, 0)
        const bytes = new Uint8Array(size)
        let at = 0
        for (const one of parts) {
          bytes.set(one, at)
          at += one.length
        }
        resolve(bytes)
      }
    }
  })
  return {
    add: (name, data, store = false) => {
      const file = store ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 })
      zip.add(file)
      file.push(data, true)
    },
    finish: () => {
      zip.end()
      return done
    },
  }
}

export async function textFileToEpub(file: File): Promise<File> {
  const text = decodeBookText(new Uint8Array(await file.arrayBuffer()))
  const identifier = `urn:uuid:${crypto.randomUUID()}`
  const title = file.name.replace(/\.txt$/i, '')
  const zip = zipBuilder()
  zip.add('mimetype', strToU8('application/epub+zip'), true)

  const titles: string[] = []
  let any = false
  for (const chapter of iterateChapters(text)) {
    if (!any && !chapter.title.trim() && !chapter.body.trim()) continue
    any = true
    titles.push(chapter.title)
    zip.add(`OEBPS/chapter-${titles.length - 1}.xhtml`, chapterDocument(chapter))
  }
  if (!any) throw new Error('The text file is empty')
  const count = titles.length
  const manifest = Array.from({ length: count }, (_, index) => `<item id="c${index}" href="chapter-${index}.xhtml" media-type="application/xhtml+xml"/>`).join('')
  const spine = Array.from({ length: count }, (_, index) => `<itemref idref="c${index}"/>`).join('')
  const nav = titles.map((chapterTitle, index) => `<li><a href="chapter-${index}.xhtml">${escapeXml(chapterTitle)}</a></li>`).join('')

  zip.add('META-INF/container.xml', strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'))
  zip.add('OEBPS/content.opf', strToU8(`<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title><dc:language>zh-CN</dc:language><dc:identifier id="id">${identifier}</dc:identifier></metadata><manifest>${manifest}<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine>${spine}</spine></package>`))
  zip.add('OEBPS/nav.xhtml', strToU8(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc" id="toc"><ol>${nav}</ol></nav></body></html>`))
  const bytes = await zip.finish()
  return new File([bytes as unknown as BlobPart], `${title}.epub`, { type: 'application/epub+zip' })
}