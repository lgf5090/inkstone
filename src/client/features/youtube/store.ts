/** The YouTube tab's one store: the saved library, its writes, and the layout the reader chose. */
import { create } from 'zustand'
import type { SavedYouTubeChannel, SavedYouTubePlaylist, YouTubeChannel, YouTubeLibrary, YouTubePlaylist, YouTubeTag, YouTubeVideo } from '@shared/youtube/model'
import { loadYouTubeUiPrefs, type YouTubeSection, type YouTubeUiPrefs } from './prefs'
import type { MetadataRefreshSummary } from './metadata'
import { createYoutubeStoreRuntime } from './youtube-store-runtime'
import type { YouTubeActionContext } from './youtube-actions-context'
import { createYoutubePrefActions } from './youtube-actions-prefs'
import { createYoutubeMetadataActions } from './youtube-actions-metadata'
import { createYoutubeLibraryActions } from './youtube-actions-library'
import { createYoutubeTagActions } from './youtube-actions-tags'

type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface MetadataRefreshState extends MetadataRefreshSummary {
  status: 'idle' | 'loading' | 'success' | 'partial' | 'error'
  completed: number
  error: string | null
}

interface VideoPatch {
  pinned?: boolean
  favorited?: boolean
  tagIds?: string[]
  notes?: string
}

export interface YouTubeState extends YouTubeUiPrefs {
  library: YouTubeLibrary
  libraryStatus: LibraryStatus
  libraryError: string | null
  refreshedVideos: Record<string, YouTubeVideo>
  metadataRefresh: MetadataRefreshState
  refreshMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshChannelsMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshPlaylistsMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshAllMetadata: () => Promise<MetadataRefreshSummary>
  reloadLibrary: () => Promise<void>
  ensureLibrary: () => void
  setPrefs: (patch: Partial<YouTubeUiPrefs>) => void
  toggleSidebar: () => void
  setSidebarWidth: (width: number) => void
  setSplitRatio: (ratio: number) => void
  toggleSection: (section: YouTubeSection) => void
  toggleTagExpanded: (tagId: string) => void
  expandTag: (tagId: string) => void
  setExpandedTags: (ids: string[]) => void
  saveVideo: (video: YouTubeVideo, patch: VideoPatch) => Promise<void>
  deleteVideos: (ids: readonly string[]) => Promise<{ deleted: string[]; failures: Array<{ id: string; message: string }> }>
  saveChannel: (channel: YouTubeChannel) => Promise<void>
  updateChannel: (channel: SavedYouTubeChannel) => Promise<void>
  removeChannel: (id: string) => Promise<void>
  savePlaylist: (playlist: YouTubePlaylist) => Promise<void>
  updatePlaylist: (playlist: SavedYouTubePlaylist) => Promise<void>
  removePlaylist: (id: string) => Promise<void>
  addTag: (input: { name: string; color: string; parentId: string | null }) => Promise<YouTubeTag>
  editTag: (id: string, patch: Partial<Pick<YouTubeTag, 'name' | 'color' | 'parentId' | 'sortOrder' | 'pinned'>>) => Promise<void>
  reorderChannels: (ids: string[]) => Promise<void>
  reorderPlaylists: (ids: string[]) => Promise<void>
  reorderTags: (ids: string[]) => Promise<void>
  removeTag: (id: string) => Promise<void>
}

const EMPTY_LIBRARY: YouTubeLibrary = { tags: [], videos: [], channels: [], playlists: [], truncated: false }
const EMPTY_METADATA_REFRESH: MetadataRefreshState = {
  status: 'idle',
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  failures: [],
  error: null,
}

const initialPrefs = loadYouTubeUiPrefs()

export const useYoutubeStore = create<YouTubeState>((set, get) => {
  const runtime = createYoutubeStoreRuntime(set, get)
  const context: YouTubeActionContext = { set, get, runtime }
  return {
...initialPrefs,
    library: EMPTY_LIBRARY,
    libraryStatus: 'idle',
    libraryError: null,
    refreshedVideos: {},
    metadataRefresh: EMPTY_METADATA_REFRESH,
    ...createYoutubePrefActions(context),
    ...createYoutubeMetadataActions(context),
    ...createYoutubeLibraryActions(context),
    ...createYoutubeTagActions(context),
  }
})
