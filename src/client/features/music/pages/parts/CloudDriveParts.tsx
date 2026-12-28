import type { ReactElement, ReactNode } from 'react'
import { CheckSquare, Upload } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../../components/primitives'
import { Empty } from '../../../../components/feedback'
import { musicText } from '../../components/labels'
import { SongList } from '../../components/SongList'
import { useMusicPlayer } from '../../store/player'

export function ImportedTracks({
  tracks,
  emptyTitle,
  emptyHint,
  onEditTrack,
  onRemoveTrack,
  heading = true,
}: {
  tracks: readonly MusicTrack[]
  emptyTitle: string
  emptyHint: string
  onEditTrack?: (track: MusicTrack) => void
  onRemoveTrack?: () => void
  heading?: boolean
}): ReactElement {
  return (
    <section aria-label={musicText('music.cloud.imported_tracks')} className="flex flex-col gap-2">
      {heading && (
        <h2 className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">
          {musicText('music.cloud.imported_tracks')}
        </h2>
      )}
      {tracks.length === 0
        ? <Empty art="folder" compact title={emptyTitle} description={emptyHint} />
        : (
          <SongList
            tracks={tracks}
            onPlay={(track, queue) => { void useMusicPlayer.getState().playTrack(track, { queue }) }}
            onEditTrack={onEditTrack}
            onRemoveTrack={onRemoveTrack}
          />
        )}
    </section>
  )
}

export function CloudPane({
  title,
  count,
  actions,
  toolbar,
  children,
}: {
  title: string
  count?: number
  actions?: ReactElement
  toolbar?: ReactElement
  children: ReactElement | ReactElement[]
}): ReactElement {
  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <header className="flex min-h-10 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
        <h2 className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">{title}</h2>
        {count !== undefined && (
          <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]">{count}</span>
        )}
        {actions && <div className="ms-auto flex min-w-0 items-center gap-1">{actions}</div>}
      </header>
      {toolbar && <div className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1.5">{toolbar}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
    </section>
  )
}

export function SelectionBar({ count, importable, busy, onImport, onDelete, onClear, deleteLabel, extraActions }: {
  count: number
  importable: number
  busy: boolean
  onImport: () => void
  onDelete: () => void
  onClear: () => void
  deleteLabel?: string
  extraActions?: ReactNode
}): ReactElement {
  return (
    <div
      role="group"
      aria-label={musicText('music.cloud.selected', { count })}
      className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2"
    >
      <CheckSquare size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
      <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
        {musicText('music.cloud.selected', { count })}
      </span>
      <span className="flex-1" />
      {importable > 0 && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={onImport}>
          {musicText('music.cloud.import_selected')}
        </Button>
      )}
      {extraActions}
      <Button size="sm" variant="secondary" disabled={busy} onClick={onDelete}>
        {deleteLabel ?? musicText('music.cloud.delete_selected')}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
        {musicText('music.cloud.clear_selection')}
      </Button>
    </div>
  )
}

export function DropOverlay(): ReactElement {
  return (
    <div className="pointer-events-none absolute inset-0 z-[var(--z-popover)] flex items-center justify-center rounded-[var(--r-lg)] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-base)]">
      <span className="flex items-center gap-2 text-[length:var(--text-13)] font-medium text-[var(--accent)]">
        <Upload size={16} aria-hidden="true" />
        {musicText('music.cloud.drop_here')}
      </span>
    </div>
  )
}
