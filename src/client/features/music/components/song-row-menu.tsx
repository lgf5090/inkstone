import {
  AudioLines,
  CloudUpload,
  Copy,
  Disc3,
  Download,
  EyeOff,
  FileDown,
  GripVertical,
  HardDriveDownload,
  Heart,
  Link2,
  ListEnd,
  ListPlus,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Server,
  Trash2,
  UserRound,
} from 'lucide-react'
import { musicArtistNames } from '@shared/music/format'
import type { MusicPlaylist, MusicTrack } from '@shared/music/model'
import { navigateToAddress } from '../../../lib/app-history'
import type { MenuItem } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { blockArtist, toggleTrackBlocked } from '../blocklist'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { musicText } from './labels'
import { LOCAL_DEVICE_SOURCE } from '../local-device/types'
import type { SongRowActions } from './song-row-actions'

/** Online sources the transfer route accepts as the origin of a cloud copy. */
const ONLINE_TRANSFER_PROVIDERS: readonly string[] = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'subsonic']

export interface SongRowMenuOptions {
  track: MusicTrack
  favoriteEntry: { pinnedAt: number | null } | undefined
  favorite: boolean
  playlists: readonly MusicPlaylist[]
  menuItems?: MenuItem[]
  extraMenuItems?: MenuItem[]
  onPlay: (track: MusicTrack) => void
  onPlayFromHere?: (track: MusicTrack) => void
  onEditTrack?: (track: MusicTrack) => void
  onRemoveTrack?: (track: MusicTrack) => void
  onMoveTrack?: (direction: -1 | 1) => void
  requestPlay: (action: () => void) => void
  copy: (text: string) => void
  actions: Pick<SongRowActions, 'findOtherSource' | 'transferTo' | 'downloadToDevice' | 'removeFromLibrary'>
  openPlaylist: () => void
  openLyrics: () => void
}

export function buildSongRowMenu(options: SongRowMenuOptions): MenuItem[] {
  const {
    track,
    favoriteEntry,
    favorite,
    playlists,
    menuItems,
    extraMenuItems,
    onPlay,
    onPlayFromHere,
    onEditTrack,
    onRemoveTrack,
    onMoveTrack,
    requestPlay,
    copy,
    actions,
    openPlaylist,
    openLyrics,
  } = options
  const toggleFavorite = useMusicLibrary.getState().toggleFavorite
  const setFavoritePinned = useMusicLibrary.getState().setFavoritePinned
  const fail = (title: string, error: unknown): void => {
    useUi.getState().toast({ title, description: error instanceof Error ? error.message : String(error), tone: 'danger' })
  }
  const trackLink = track.provider === 'netease'
    ? track.kind === 'podcast'
      ? `https://music.163.com/program?id=${encodeURIComponent(track.programId || track.providerId)}`
      : `https://music.163.com/song?id=${encodeURIComponent(track.providerId)}`
    : ''
  const linkedArtists = track.artists.filter((artist) => artist.id)
  const sourceQuery = track.provider && track.provider !== 'netease' ? `?source=${encodeURIComponent(track.provider)}` : ''
  const linkedViews: MenuItem[] = [
    ...linkedArtists.map((artist): MenuItem => ({
      id: `artist-${artist.id}`,
      label: musicText('music.song.view_artist', { name: artist.name }),
      icon: <UserRound size={14} />,
      onSelect: () => navigateToAddress(`/music/artist/${encodeURIComponent(artist.id)}${sourceQuery}`),
    })),
    ...(track.kind === 'podcast' && track.albumId
      ? [{
          id: 'view-podcast',
          label: musicText('music.song.view_podcast'),
          icon: <Disc3 size={14} />,
          onSelect: () => navigateToAddress(`/music/podcast/${encodeURIComponent(track.albumId)}`),
        } as MenuItem]
      : track.albumId
        ? [{
            id: 'view-album',
            label: musicText('music.song.view_album', { name: track.album }),
            icon: <Disc3 size={14} />,
            onSelect: () => navigateToAddress(`/music/album/${encodeURIComponent(track.albumId)}${sourceQuery}`),
          }]
        : []),
  ]
  if (menuItems) return [...menuItems, ...(extraMenuItems ?? [])]
  if (track.source === LOCAL_DEVICE_SOURCE) {
    return [
      {
        id: 'play',
        label: musicText('music.song.play'),
        icon: <Play size={14} />,
        onSelect: () => requestPlay(() => onPlay(track)),
      },
      {
        id: 'play-next',
        label: musicText('music.song.play_next'),
        icon: <ListPlus size={14} />,
        onSelect: () => {
          useMusicPlayer.getState().addNext(track)
        },
      },
      {
        id: 'add-queue',
        label: musicText('music.song.add_to_queue'),
        icon: <ListEnd size={14} />,
        onSelect: () => {
          useMusicPlayer.getState().appendToQueue(track)
          useUi.getState().toast({ title: musicText('music.song.added_to_queue'), tone: 'success' })
        },
      },
      {
        id: 'play-from-here',
        label: musicText('music.song.play_from_here'),
        icon: <Play size={14} />,
        onSelect: () => requestPlay(() => (onPlayFromHere ?? onPlay)(track)),
      },
      {
        id: 'copy-title',
        label: musicText('music.song.copy_title'),
        icon: <Copy size={14} />,
        separatorBefore: true,
        onSelect: () => copy(track.title),
      },
      {
        id: 'copy-title-artist',
        label: musicText('music.song.copy_title_artist'),
        icon: <Copy size={14} />,
        onSelect: () => copy(`${track.title} - ${musicArtistNames(track)}`),
      },
      {
        id: 'download-lyrics',
        label: musicText('music.song.download_lyrics'),
        icon: <FileDown size={14} />,
        onSelect: openLyrics,
      },
      ...(onMoveTrack
        ? [
            {
              id: 'move-up',
              label: musicText('music.song.move_up'),
              icon: <GripVertical size={14} />,
              onSelect: () => onMoveTrack(-1),
            },
            {
              id: 'move-down',
              label: musicText('music.song.move_down'),
              icon: <GripVertical size={14} />,
              onSelect: () => onMoveTrack(1),
            },
          ]
        : []),
      ...(onRemoveTrack
        ? [{
            id: 'remove',
            label: musicText('music.song.remove'),
            icon: <Trash2 size={14} />,
            separatorBefore: true,
            onSelect: () => { void actions.removeFromLibrary() },
          }]
        : []),
      ...(extraMenuItems ?? []),
    ]
  }
  return [
    {
      id: 'play',
      label: musicText('music.song.play'),
      icon: <Play size={14} />,
      onSelect: () => requestPlay(() => onPlay(track)),
    },
    {
      id: 'play-next',
      label: musicText('music.song.play_next'),
      icon: <ListPlus size={14} />,
      onSelect: () => {
        useMusicPlayer.getState().addNext(track)
      },
    },
    {
      id: 'add-queue',
      label: musicText('music.song.add_to_queue'),
      icon: <ListEnd size={14} />,
      onSelect: () => {
        useMusicPlayer.getState().appendToQueue(track)
        useUi.getState().toast({ title: musicText('music.song.added_to_queue'), tone: 'success' })
      },
    },
    {
      id: 'play-from-here',
      label: musicText('music.song.play_from_here'),
      icon: <Play size={14} />,
      onSelect: () => requestPlay(() => (onPlayFromHere ?? onPlay)(track)),
    },
    ...(track.kind === 'song'
      ? [{
          id: 'find-other-source',
          label: musicText('music.song.find_other_source'),
          icon: <AudioLines size={14} />,
          onSelect: () => { void actions.findOtherSource() },
        }]
      : []),
    {
      id: 'copy-title',
      label: musicText('music.song.copy_title'),
      icon: <Copy size={14} />,
      separatorBefore: true,
      onSelect: () => copy(track.title),
    },
    {
      id: 'copy-title-artist',
      label: musicText('music.song.copy_title_artist'),
      icon: <Copy size={14} />,
      onSelect: () => copy(`${track.title} - ${musicArtistNames(track)}`),
    },
    ...(trackLink
      ? [{
          id: 'copy-link',
          label: musicText('music.song.copy_link'),
          icon: <Link2 size={14} />,
          onSelect: () => copy(trackLink),
        }]
      : []),
    ...linkedViews,
    ...(ONLINE_TRANSFER_PROVIDERS.includes(track.provider)
      ? [
          ...(track.r2Key
            ? []
            : [{
                id: 'transfer-r2',
                label: musicText('music.song.transfer_r2'),
                icon: <HardDriveDownload size={14} />,
                separatorBefore: true,
                onSelect: () => actions.transferTo('r2'),
              }]),
          {
            id: 'transfer-webdav',
            label: musicText('music.song.transfer_webdav'),
            icon: <CloudUpload size={14} />,
            separatorBefore: !track.r2Key,
            onSelect: () => actions.transferTo('webdav'),
          },
          {
            id: 'transfer-alist',
            label: musicText('music.song.transfer_alist'),
            icon: <Server size={14} />,
            onSelect: () => actions.transferTo('alist'),
          },
        ]
      : []),
    {
      id: 'download-device',
      label: musicText('music.song.download_device'),
      icon: <Download size={14} />,
      onSelect: () => { void actions.downloadToDevice() },
    },
    {
      id: 'download-lyrics',
      label: musicText('music.song.download_lyrics'),
      icon: <FileDown size={14} />,
      onSelect: openLyrics,
    },
    {
      id: 'playlist',
      label: musicText('music.song.add_to_playlist'),
      icon: <Plus size={14} />,
      disabled: playlists.length === 0,
      onSelect: openPlaylist,
    },
    ...(favoriteEntry
      ? [{
          id: 'pin',
          label: musicText(favoriteEntry.pinnedAt ? 'music.song.unpin' : 'music.song.pin'),
          icon: favoriteEntry.pinnedAt ? <PinOff size={14} /> : <Pin size={14} />,
          checked: Boolean(favoriteEntry.pinnedAt),
          onSelect: () => {
            const next = !favoriteEntry.pinnedAt
            void setFavoritePinned(track.id, next).then((saved) => {
              if (!saved) {
                fail(musicText('music.song.action_failed'), new Error(musicText('music.library.error.favorite')))
                return
              }
              useUi.getState().toast({
                title: musicText(next ? 'music.song.pinned' : 'music.song.unpinned'),
                tone: 'success',
              })
            })
          },
        }]
      : []),
    ...(onEditTrack
      ? [{
          id: 'edit',
          label: musicText('music.song.edit'),
          icon: <Pencil size={14} />,
          onSelect: () => onEditTrack(track),
        }]
      : []),
    ...(onMoveTrack
      ? [
          {
            id: 'move-up',
            label: musicText('music.song.move_up'),
            icon: <GripVertical size={14} />,
            onSelect: () => onMoveTrack(-1),
          },
          {
            id: 'move-down',
            label: musicText('music.song.move_down'),
            icon: <GripVertical size={14} />,
            onSelect: () => onMoveTrack(1),
          },
        ]
      : []),
    ...(onRemoveTrack
      ? [{
          id: 'remove',
          label: musicText('music.song.remove'),
          icon: <Trash2 size={14} />,
          separatorBefore: true,
          onSelect: () => { void actions.removeFromLibrary() },
        }]
      : []),
    {
      id: 'favorite',
      label: musicText(favorite ? 'music.song.unfavorite' : 'music.song.favorite'),
      icon: <Heart size={14} />,
      separatorBefore: !onRemoveTrack,
      onSelect: () => {
        void toggleFavorite(track)
      },
    },
    {
      id: 'block-track',
      label: musicText('music.song.block_track'),
      icon: <EyeOff size={14} />,
      separatorBefore: true,
      onSelect: () => {
        const blocked = toggleTrackBlocked(track)
        useUi.getState().toast({
          title: musicText(blocked ? 'music.song.blocked' : 'music.song.unblocked'),
          tone: 'success',
        })
      },
    },
    ...(track.artists[0]
      ? [{
          id: 'block-artist',
          label: musicText('music.song.block_artist', { artist: track.artists[0].name }),
          icon: <EyeOff size={14} />,
          onSelect: () => {
            blockArtist(track.artists[0]!.name)
            useUi.getState().toast({
              title: musicText('music.song.blocked_artist', { artist: track.artists[0]!.name }),
              tone: 'success',
            })
          },
        }]
      : []),
    ...(extraMenuItems ?? []),
  ]
}
