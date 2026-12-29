/**
 * The library's handle on the template shell, and the badge that says which syntax a body is written in.
 *
 * Two separate jobs, and the second one is why `isTemplaterTemplate` is exported at all: a card's badge and
 * the library's filters have to agree with each other, so they read one judgement rather than each carrying
 * its own copy of the pattern. It is also the judgement a caller outside this feature has to be able to ask:
 * QuickAdd's Template choice cannot read `lib/templater/detection.ts` for itself, because that module is part
 * of the sandbox and `lib/quickadd` is guarded against reaching it.
 *
 * The first job is indirection, not routing. The engine is a QuickJS wasm binary behind a worker, and pressing
 * a card must not be the reason a reader downloads it, so everything past these functions arrives through
 * a dynamic import — `tests/templater-offline-footprint.test.ts` is what notices if that goes away. Which of
 * the two renderers a body needs is decided one level down, in `run-shell.ts`, so that a card, a chord, a
 * command and the file-creation trigger cannot give the same template four different answers.
 */
import { detectEngine } from '../../lib/templater/detection'
import type { TemplateOrigin } from "@/features/templater/run-shell"
import type { Note, NoteTemplate } from '@shared/types'
import { renderNewNoteTemplate } from '@shared/note-template-render'

/** Whether this body is written in Templater's syntax — the badge, the filter, and the QuickAdd route. */
export function isTemplaterTemplate(template: NoteTemplate): boolean {
  return bodyRunsCode(template.content)
}

/**
 * The same judgement on a body that is not a library row yet.
 *
 * A community card's text is not a `NoteTemplate` until the reader imports it, and casting one shape onto
 * another to reuse a predicate is how a field that does not exist gets read as `undefined` later.
 */
export function bodyRunsCode(content: string): boolean {
  return detectEngine(content) === 'templater'
}

/**
 * Whether this body asks the assistant to write something when the note is made.
 *
 * `{{ai: …}}` runs no JavaScript, but it does start a model turn with the reader's tools and account
 * budget. A gallery body with a slot is therefore the same kind of stranger-supplied action as a
 * script: it has to be imported — read first — before it may run where it stands.
 */
export function bodyHasAiSlots(content: string): boolean {
  const rendered = renderNewNoteTemplate(content, { title: '' })
  // `aiBlocked` is the undeclared case: the marker is still there, and the import gate belongs on it even
  // though a run would leave it unfilled until the author declares the capability.
  return rendered.aiSlots.length > 0 || rendered.aiBlocked > 0
}

/**
 * Make one new note from a library template, whichever syntax it is written in.
 *
 * Returns whether a note was made, which is the shape every caller here wants: the note's own id means nothing
 * to a panel that closes itself, and a refusal is already on screen as a toast the shell raised.
 *
 * `origin` travels all the way to the shell, which is where a row's provenance becomes a capability profile:
 * a gallery row used without importing runs read-only, whatever syntax it is written in.
 */
export async function createNoteWithEngine(template: NoteTemplate, folderId: string | null, origin: TemplateOrigin = 'library'): Promise<boolean> {
  const shell = await import("@/features/templater/run-shell")
  // An empty title means "whatever the template's own name says", which is upstream's behaviour for
  // `create_new` and this app's behaviour for the picker; a caller that knows the name passes it in.
  return shell.createNoteFromTemplate(template, { folderId, title: '' }, origin)
}

/** Splice one library template into the note the reader is looking at. */
export async function insertNoteWithEngine(template: NoteTemplate, origin: TemplateOrigin = 'library'): Promise<boolean> {
  const shell = await import("@/features/templater/run-shell")
  return shell.insertTemplateIntoActiveNote(template, origin)
}

/**
 * Render one library body and hand back its text, writing nothing.
 *
 * The third route the shell offers, for a caller that owns its own write: QuickAdd's Template choice
 * resolves the title, the folder, the tags, the link-back and its conflict rules, so it needs the document
 * and not a door that places it. Which syntax the body is written in stays the caller's question to ask —
 * {@link bodyRunsCode} is right beside this — because this function runs whatever it is handed.
 */
export async function renderTemplaterBody(
  template: NoteTemplate,
  target: Note | null,
  frozenTitle: string,
): Promise<{ text: string; cursor: number | null } | null> {
  const shell = await import("@/features/templater/run-shell")
  return shell.renderTemplateBodyText(template, target, frozenTitle)
}
