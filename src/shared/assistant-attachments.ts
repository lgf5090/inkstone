/** Chat attachment and audio attachment contracts. */
import type { AttachmentSense } from './assistant-models'
import type { AssistantProtocol } from './assistant-primitives'
/** How many files one message may carry: enough for a comparison, small enough for one request body. */
export const MAX_CHAT_ATTACHMENTS = 8

/** One uploaded file, as the composer and the transcript both show it. */
export const CHAT_ATTACHMENT_QUOTA_BYTES = 512 * 1024 * 1024

export const CHAT_ATTACHMENT_QUOTA_COUNT = 500

export const CHAT_ATTACHMENT_RETENTION_DAYS = 30

export interface ChatAttachment {
  id: string
  kind: 'image' | 'file'
  filename: string
  mime: string
  size: number
  /** The R2 path (`chat/images/<user>/<id>.png`); the client never needs it, the server always does. */
  key: string
  createdAt: number
}

/**
 * The sense a file asks of a model, or null when a turn already knows how to read it.
 *
 * A text file is decoded into the prompt and a picture rides with it as an image part, so both are answered
 * by every path the composer offers. A recording asks for `audio` and a clip for `video`, and the two are
 * not the same list as `ASSISTANT_MODEL_MODALITIES`: this one is about what a file *wants*, which outlives
 * any switch the app can honestly offer.
 *
 * Whether one particular recording can be sent is a narrower question, answered by `audioFormatFor` and
 * `protocolCarriesAudio`, and this function is not it — a `.m4a` is still `audio` here even though no
 * provider would decode it.
 *
 * One function answers the question because three surfaces have to give the same answer: the worker names
 * the file in the model-facing block, the composer warns the reader before the turn is paid for, and the
 * viewer says so on the panel it opens. A second definition is a second place for those to drift, and the
 * drift is a chip that claims a file went into a turn that could never have read it.
 */
export function attachmentModality(mime: string, filename: string): AttachmentSense | null {
  const lower = `${mime} ${filename}`.toLocaleLowerCase()
  if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|flac|ogg|aac)$/.test(lower)) return 'audio'
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|avi|mkv)$/.test(lower)) return 'video'
  return null
}

/**
 * The containers the audio field is documented to take.
 *
 * Not a wider list on purpose: `format` is an enum at the far end, and a request carrying one it does not
 * know is refused outright — the whole turn costs the reader and answers nothing. Guessing `mp3` for a
 * `.flac` would trade one honest refusal for a provider error.
 */
export type ChatAudioFormat = 'mp3' | 'wav'

export const AUDIO_WAV_MIME = /^audio\/(x-)?(wav|wave|pcm)$/

export const AUDIO_MP3_MIME = /^audio\/(mpeg|mp3)$/

export const AUDIO_MP3_NAME = /\.(mp3|mpega)$/

export const AUDIO_WAV_NAME = /\.(wav|wave)$/

/**
 * Which container these bytes are, or null when nothing downstream would decode them.
 *
 * A browser hands a dragged file with no `type` at all, so the extension answers too — the same pair the
 * pickers and `attachmentModality` already read. The name is checked last because a file called `song.mp3`
 * that is really a FLAC is a request the provider refuses; when a type is present and says something else,
 * the type wins and the answer is null.
 */
export function audioFormatFor(mime: string, filename: string): ChatAudioFormat | null {
  const type = mime.toLocaleLowerCase().split(';')[0]!.trim()
  if (type) {
    if (AUDIO_WAV_MIME.test(type)) return 'wav'
    if (AUDIO_MP3_MIME.test(type)) return 'mp3'
    return null
  }
  const lower = filename.toLocaleLowerCase()
  if (AUDIO_WAV_NAME.test(lower)) return 'wav'
  if (AUDIO_MP3_NAME.test(lower)) return 'mp3'
  return null
}

/**
 * The wires that have a field for audio bytes.
 *
 * `openai` is the chat-completions shape every imitator copies, and it is the one with `input_audio`.
 * Anthropic's messages API has no audio block at all, and Gemini's `inline_data` would be a third shape
 * this app has no case for sending — so on those two a recording is named in the turn and never carried,
 * whatever the reader has ticked.
 */
export const AUDIO_CARRYING_PROTOCOLS: readonly AssistantProtocol[] = ['openai']

/** Whether this protocol's request builder can be handed a recording's bytes. */
export function protocolCarriesAudio(protocol: AssistantProtocol): boolean {
  return AUDIO_CARRYING_PROTOCOLS.includes(protocol)
}

/**
 * A recording is sent inline up to this size.
 *
 * Half the ceiling a chat file is stored under, on purpose: base64 costs about a third again of the bytes,
 * eight attachments is the composer's own limit, and a body of four megabytes is also four megabytes of the
 * isolate held for the answer. Below this the reader gets the recording; above it they get a line saying so,
 * which is what a picture already does at its own number.
 *
 * The number lives here rather than in the worker because two surfaces have to answer with it: the request
 * builder that decides whether these bytes ride at all, and the composer that refuses the file before a byte
 * of it leaves the browser. A second copy of it in the client would be a ceiling the worker never agreed to.
 */
export const AUDIO_SEND_MAX_BYTES = 2 * 1024 * 1024

/**
 * The audio entries a file picker may be given, when it may be given any.
 *
 * The system picker filters on the mime and on the extension, and a browser that cannot name a type hands
 * back an empty one, so both forms are listed. The two containers are exactly the ones `audioFormatFor`
 * answers a format for — never a wider list: `format` is an enum at the far end of the request, and an
 * offer the field would refuse is a file the reader picked with their own hands and the turn then named
 * back unread.
 *
 * Whether they belong in the attribute at all is not this list's decision; it is the model's, and the
 * composer asks the queue's own refusal. See `chatAttachmentAccept`.
 */
export const CHAT_AUDIO_ACCEPT: readonly string[] = [
  'audio/mpeg', 'audio/wav', 'audio/x-wav', '.mp3', '.wav',
]
