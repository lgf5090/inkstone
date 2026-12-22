/**
 * What an attached file means to the model.
 *
 * A reader who attaches a document expects the assistant to have read it, so a text file's bytes go
 * into the user's own turn — which is also what keeps them available on the next turn and in the rolling
 * summary. A side channel the model could only reach once would lose the file as soon as the
 * conversation moved on.
 *
 * A picture is a different shape of thing: it travels as an image part of the same turn, and only when the
 * model is marked able to see. The line the reader sees in the transcript says which of the two
 * happened, so nothing ever claims to have shown the model an image it did not receive.
 *
 * A recording is the third shape, and it travels too: the OpenAI-compatible request builder puts its base64
 * beside the picture in the same part list. Four things have to be true for that — the model is ticked for
 * audio, the protocol is one with a field for it, the container is one the provider decodes, and the file is
 * inside the ceiling below — and each of them gets its own line in the block when it fails, because "not
 * sent" and "not sent for a reason you can fix" are different answers for the reader.
 *
 * A clip is the fourth, and it has no door: no request builder here carries one and nothing local decodes
 * it into words. It is named, never read, and the composer says so before the turn is paid for.
 */
import {
  attachmentModality,
  AUDIO_SEND_MAX_BYTES,
  audioFormatFor,
  protocolCarriesAudio,
  type AssistantModelModality,
  type AssistantProtocol,
} from '@shared/assistant'
import {
  CHAT_FILE_CHAR_CAP,
  CHAT_TEXT_INLINE_BYTES,
  CHAT_TOTAL_CHAR_CAP,
  base64FromBytes,
  isTextualAttachment,
  readChatObject,
} from './chat-files'
import type { ChatAudioPart } from './upstream'
import type { Env } from '../env'
import { assertRelayableEndpoint } from '@shared/ai-proxy-guard'
import { readStreamWithinLimit } from '../lib/request'
import type { AssistantStore } from './store'

/** How large a picture linked from a Markdown file may be before it is left out of the turn. */
const LINKED_IMAGE_MAX_BYTES = 5 * 1024 * 1024

/**
 * The token each attachment line starts with.
 *
 * It is English on purpose: this block is model-facing prompt text, never the reader's UI, and the
 * reader's own labels come from the locale catalog the composer draws.
 */
export const ATTACHMENT_MARKER = '[attachment'

/** A picture is sent inline up to this size; past it the base64 body costs more than it answers. */
export const IMAGE_SEND_MAX_BYTES = 4 * 1024 * 1024

/** The shortest fence an attachment's text is wrapped in; a body with a longer run pushes it up. */
const FENCE_MIN_TICKS = 3

/**
 * The two fence lines around one attachment's text.
 *
 * The tag is drawn here rather than read off the filename: a marker the reader can spell into a name is a
 * marker they can put a closing line with, and attachment text that has escaped its block is attachment
 * text standing where the instructions stand. The run of backticks is then one longer than the longest run
 * the wrapped body carries, so no line of that body ends the block either, and a body that happened to
 * contain this draw gets another.
 */
function attachmentFence(body: string): { open: string, close: string } {
  let tag = crypto.randomUUID()
  while (body.includes(tag)) tag = crypto.randomUUID()
  const ticks = '`'.repeat(Math.max(FENCE_MIN_TICKS, longestRun(body, '`') + 1))
  return { open: `${ticks}${tag}`, close: ticks }
}

/** The longest unbroken run of `char` in `text`, which is the length a fence has to exceed. */
function longestRun(text: string, char: string): number {
  let longest = 0
  let run = 0
  for (const symbol of text) {
    run = symbol === char ? run + 1 : 0
    if (run > longest) longest = run
  }
  return longest
}

/**
 * Reader-supplied text as it may be written in front of the model: one line, and carrying no fence of its
 * own.
 *
 * A file's name and its type are the reader's text, while this line is model-facing prose, so a newline and
 * three backticks in either would otherwise open or close a block this function did not write.
 */
function modelFacingLabel(text: string): string {
  return text.replace(/[`\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
}

export interface AttachmentPayload {
  /** The block appended to the reader's own text for the model. */
  block: string
  images: { mime: string, dataUrl: string }[]
  /**
   * Recordings that ride with this turn, as bare base64 and the container name the field asks for.
   *
   * Not a data URL, whatever `images` is: `input_audio` takes the encoded bytes and nothing else, and a
   * `data:` prefix in front of them is a request the provider reads as a corrupt file.
   */
  audio: ChatAudioPart[]
}

/**
 * The model-facing block for every file one turn carries, plus the pictures that travel with it.
 *
 * Reads the reader's own attachments by id: an id that is not theirs, or whose bytes are gone, is named in
 * the block rather than silently dropped, so the transcript never claims a file arrived that did not.
 *
 * What a file costs this turn is decided here, against one character budget shared by text files and by
 * documents the browser read out — and a file whose words did not fit is named in the block rather than
 * left silent, because a model reading a turn where an attachment simply says nothing has no way to find
 * out that anything is missing.
 */
/**
 * Images a Markdown file links to, fetched under the same rules as any other outbound request.
 *
 * Only http(s), no redirects, a five-second clock, an image content type and a small size ceiling. Four at
 * most, because this is context the reader did not attach by hand and the turn still has a budget.
 */
async function linkedImages(markdown: string, room: number): Promise<{ mime: string, dataUrl: string }[]> {
  if (room <= 0) return []
  const urls = [...new Set([...markdown.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)].map((match) => match[1]!))].slice(0, room)
  const out: { mime: string, dataUrl: string }[] = []
  for (const raw of urls) {
    let target: URL
    try { target = assertRelayableEndpoint(raw) } catch { continue }
    const signal = AbortSignal.timeout(5_000)
    try {
      const response = await fetch(target, { signal, redirect: 'error' })
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok || !type.startsWith('image/')) continue
      // A declared length over the ceiling is refused before a byte of it is read; a body that lies about
      // its length is cut off by the capped reader, which cancels the stream as soon as the ceiling passes.
      const declared = Number(response.headers.get('content-length') ?? '')
      if (Number.isFinite(declared) && declared > LINKED_IMAGE_MAX_BYTES) continue
      const bytes = await readStreamWithinLimit(response.body, LINKED_IMAGE_MAX_BYTES)
      if (!bytes) continue
      const mime = type.split(';')[0]!
      out.push({ mime, dataUrl: `data:${mime};base64,${base64FromBytes(bytes)}` })
    } catch {
      // A broken link is simply not added; the file's words are still there and the model can cite those.
    }
  }
  return out
}

export async function expandChatAttachments(
  store: AssistantStore,
  env: Env,
  ids: readonly string[],
  vision: boolean,
  modalities: readonly AssistantModelModality[] = [],
  /**
   * Whether a picture's bytes travel with this call.
   *
   * False for a turn far enough back that re-sending its images would cost more than the answer: the
   * file is still named, so the model knows the reader attached one, and the transcript never claims a
   * picture was shown that was not. A recording is held to the same window for the same reason — the
   * bytes are heavier, not lighter.
   */
  includeImages = true,
  /**
   * Which request format this turn is going to be written in, or null when no call has been picked yet.
   *
   * `modalities` says what the reader marked; this says what the wire can carry. Only the second half lets
   * a recording's bytes join the body, and the two are asked separately because they are two different
   * things for the reader to change.
   */
  protocol: AssistantProtocol | null = null,
  /** Whether images linked from a text/Markdown file may be fetched into this turn. */
  fetchExternalImages = false,
): Promise<AttachmentPayload> {
  if (!ids.length) return { block: '', images: [], audio: [] }
  const rows = await store.chatAttachments(ids)
  const found = new Map(rows.map((row) => [row.id, row]))
  const extracted = await store.chatAttachmentTexts(ids)
  const images: { mime: string, dataUrl: string }[] = []
  const audio: ChatAudioPart[] = []
  const lines: string[] = []
  let used = 0
  // How many files had words that this turn's budget could not hold. Named in the block, because a model
  // reading a turn whose fourth attachment is simply silent has no way to find out that it is missing.
  let leftOut = 0
  // One place spends the per-turn budget, so a text file and a document the browser read are held to the
  // same ceiling and the same "first N characters" honesty.
  const pushText = (header: string, text: string, source: string): void => {
    const room = Math.max(0, Math.min(CHAT_FILE_CHAR_CAP, CHAT_TOTAL_CHAR_CAP - used))
    if (!room) {
      leftOut++
      lines.push(`${header} (this turn's attachment budget is full; contents not read)`)
      return
    }
    const taken = text.slice(0, room)
    used += taken.length
    const note = text.length > taken.length ? ` (first ${room} characters)` : ''
    const fence = attachmentFence(taken)
    lines.push(`${header}${note}${source}\n${fence.open}\n${taken}\n${fence.close}`)
  }
  for (const id of ids) {
    const row = found.get(id)
    if (!row) {
      lines.push(`${ATTACHMENT_MARKER}: a file that is no longer here]`)
      continue
    }
    const header = `${ATTACHMENT_MARKER}: ${modelFacingLabel(row.filename)}, ${modelFacingLabel(row.mime || 'unknown type')}, ${Math.round(row.size / 1024)} KB]`
    if (row.kind === 'image') {
      if (!vision) {
        lines.push(`${header} (the reader can see this picture; this model is not marked as able to)`)
        continue
      }
      if (!includeImages) {
        // Older than the image window. Saying so is the honest line: the file was attached, and the
        // model is told it is there without being handed megabytes of base64 for a turn already read.
        lines.push(`${header} (an earlier picture; not re-sent with this turn)`)
        continue
      }
      const bytes = await readChatObject(env, row.key)
      if (!bytes) {
        lines.push(`${header} (the stored image could not be read)`)
      } else if (bytes.byteLength > IMAGE_SEND_MAX_BYTES) {
        lines.push(`${header} (larger than ${Math.round(IMAGE_SEND_MAX_BYTES / 1024 / 1024)} MB; not sent)`)
      } else {
        images.push({
          mime: row.mime || 'image/png',
          dataUrl: `data:${row.mime || 'image/png'};base64,${base64FromBytes(bytes)}`,
        })
        lines.push(`${header} (sent to the model with this turn)`)
      }
      continue
    }
    if (!isTextualAttachment(row.mime, row.filename)) {
      // Four answers belong here, and they are four different sentences the reader can act on: a tick they
      // left off, a wire with no field for the bytes, a container no provider decodes, a file above the
      // ceiling. One "not sent" for all four is how a reader re-attaches the same clip to the same model.
      // Each line says what happened to the bytes, so the transcript never reads as a file the model saw.
      const sense = attachmentModality(row.mime, row.filename)
      if (sense === 'video') {
        lines.push(`${header} (no request format in this app carries a clip, so it was not sent)`)
        continue
      }
      if (sense === 'audio') {
        if (!modalities.includes('audio')) {
          lines.push(`${header} (the reader can play this; this model is not marked as able to take audio)`)
          continue
        }
        if (!protocol || !protocolCarriesAudio(protocol)) {
          lines.push(`${header} (audio is ticked for this model, but the ${protocol ?? 'unknown'} request format carries no audio field; not sent)`)
          continue
        }
        const format = audioFormatFor(row.mime, row.filename)
        if (!format) {
          lines.push(`${header} (${modelFacingLabel(row.mime || 'this file type')} is not a container the request carries; not sent)`)
          continue
        }
        if (row.size > AUDIO_SEND_MAX_BYTES) {
          lines.push(`${header} (larger than ${Math.round(AUDIO_SEND_MAX_BYTES / 1024 / 1024)} MB; not sent)`)
          continue
        }
        if (!includeImages) {
          lines.push(`${header} (an earlier recording; not re-sent with this turn)`)
          continue
        }
        const bytes = await readChatObject(env, row.key)
        if (!bytes) {
          lines.push(`${header} (the stored recording could not be read)`)
        } else {
          audio.push({ mime: row.mime || 'audio/mpeg', base64: base64FromBytes(bytes), format })
          lines.push(`${header} (sent to the model with this turn)`)
        }
        continue
      }
      // A PDF's words were read by the browser's own parser at upload time, because the worker cannot
      // pull them out of the bytes; a file that had none is named and nothing more is claimed.
      const text = extracted.get(row.id)
      if (text) {
        pushText(header, text, ' (text read from the file)')
        if (fetchExternalImages && vision && includeImages) images.push(...await linkedImages(text, Math.max(0, 4 - images.length)))
      } else lines.push(`${header} (not text; contents not read)`)
      continue
    }
    const bytes = await readChatObject(env, row.key)
    if (!bytes) {
      lines.push(`${header} (contents could not be read)`)
      continue
    }
    if (bytes.byteLength > CHAT_TEXT_INLINE_BYTES) {
      lines.push(`${header} (larger than ${Math.round(CHAT_TEXT_INLINE_BYTES / 1024)} KB; contents not read)`)
      continue
    }
    const decoded = new TextDecoder().decode(bytes)
    pushText(header, decoded, '')
    if (fetchExternalImages && vision && includeImages) images.push(...await linkedImages(decoded, Math.max(0, 4 - images.length)))
  }
  // Said once, after every file has been named: a turn whose remaining attachments go quiet looks like
  // empty documents rather than like a turn the budget ran out on, and the model cannot ask about a
  // difference it was never shown.
  const shortfall = leftOut
    ? `\n\n${ATTACHMENT_MARKER}: text from ${leftOut} of the ${ids.length} attached files was left out of this turn — `
      + `its ${CHAT_TOTAL_CHAR_CAP}-character attachment budget was already spent on the files above]`
    : ''
  return { block: `${lines.join('\n\n')}${shortfall}`, images, audio }
}
