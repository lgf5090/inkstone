export async function writeWithTimeout(
  writer: { write: (chunk: Uint8Array) => Promise<void> },
  chunk: Uint8Array,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      writer.write(chunk),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('stream_write_timeout')), timeoutMs)
      }),
    ])
    return true
  } catch {
    return false
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
