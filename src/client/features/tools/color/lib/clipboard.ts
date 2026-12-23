/**
 * Clipboard access for the Color Assistant.
 *
 * `navigator.clipboard.writeText` rejects when the document is not focused, the permission is denied, or
 * the page is not a secure context. Callers need a plain yes/no answer so the toast can say what really
 * happened instead of claiming success over a refused write.
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // A refused write is a normal browser answer, not an exception worth propagating; the caller reports it.
    return false
  }
}