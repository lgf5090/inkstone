/**
 * Accumulates real listening time from position ticks instead of trusting the furthest position.
 *
 * Native `timeupdate` ticks arrive about every 250 ms (occasionally up to ~1 s when throttled in a
 * background tab), so any step outside (0, MAX_TICK_DELTA_MS] — a seek, a loop wrap or a paused gap —
 * only moves the baseline and adds nothing to the total.
 */
export const MAX_TICK_DELTA_MS = 2_000

export class ListenDeltaAccumulator {
  private lastPositionMs: number | null = null
  private totalMs = 0

  get listenedMs(): number {
    return this.totalMs
  }

  /** Clear the total and set the baseline position for the next tick. */
  reset(positionMs: number | null = null): void {
    this.lastPositionMs = positionMs
    this.totalMs = 0
  }

  /** Move the baseline to an explicit resume or seek point without resetting accumulated time. */
  rebase(positionMs: number): void {
    this.lastPositionMs = positionMs
  }

  advance(positionMs: number, playing: boolean): void {
    const previous = this.lastPositionMs
    this.lastPositionMs = positionMs
    if (!playing || previous === null) return
    const deltaMs = positionMs - previous
    if (deltaMs <= 0 || deltaMs > MAX_TICK_DELTA_MS) return
    this.totalMs += deltaMs
  }
}
