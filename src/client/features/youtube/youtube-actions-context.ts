import type { YouTubeState } from './store'
import type { YouTubeStoreRuntime } from './youtube-store-runtime'

/** Shared runtime and store accessors for YouTube action factories. */
export interface YouTubeActionContext {
  set: (partial: Partial<YouTubeState> | ((state: YouTubeState) => Partial<YouTubeState>)) => void
  get: () => YouTubeState
  runtime: YouTubeStoreRuntime
}
