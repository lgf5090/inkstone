import { create } from 'zustand'
import type { MusicTrack } from '@shared/music/model'

interface AccompanimentSessionState {
  original: MusicTrack | null
  variant: MusicTrack | null
  remember: (original: MusicTrack, variant: MusicTrack) => void
  clear: () => void
}

/** Session-only pair for toggling back from a switched accompaniment to the original track. */
export const useAccompanimentSession = create<AccompanimentSessionState>((set) => ({
  original: null,
  variant: null,
  remember(original, variant) {
    set({ original, variant })
  },
  clear() {
    set({ original: null, variant: null })
  },
}))
