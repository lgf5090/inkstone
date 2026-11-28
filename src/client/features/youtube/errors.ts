/** The sentence shown for a failed YouTube request, including non-Error rejections. */
export function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}
