import { useState, type ReactElement } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { navigateToAddress } from '../../../lib/app-history'
import { useMusicLibrary } from '../store/library'
import { musicText } from './labels'

export function PlaylistInvitesSection(): ReactElement | null {
  const invites = useMusicLibrary((state) => state.playlistInvites)
  const respondToPlaylistInvite = useMusicLibrary((state) => state.respondToPlaylistInvite)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (invites.length === 0) return null

  const respond = async (playlistId: string, status: 'accepted' | 'declined'): Promise<void> => {
    setPendingId(playlistId)
    setError(null)
    try {
      if (!(await respondToPlaylistInvite(playlistId, status))) throw new Error(musicText('music.library.error.collaboration'))
      if (status === 'accepted') navigateToAddress(`/music/playlist/${playlistId}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section aria-labelledby="music-playlist-invites-title" className="mx-1 mb-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
      <h2 id="music-playlist-invites-title" className="px-1 pb-1 text-[length:var(--text-11)] font-semibold text-[var(--text-primary)]">
        {musicText('music.playlist.invites_title')}
      </h2>
      {error && <p role="alert" className="px-1 pb-1 text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}
      <ul className="flex flex-col gap-2">
        {invites.map((invite) => (
          <li key={invite.playlistId}>
            <p className="truncate px-1 text-[length:var(--text-12)] text-[var(--text-primary)]" title={invite.playlistName}>{invite.playlistName}</p>
            <p className="truncate px-1 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
              {musicText('music.playlist.invited_by', { name: invite.ownerName })}
            </p>
            <div className="mt-1 flex gap-1">
              <Button
                size="sm"
                variant="primary"
                icon={<Check size={13} />}
                disabled={pendingId !== null}
                onClick={() => { void respond(invite.playlistId, 'accepted') }}
              >
                {musicText('music.playlist.accept_invite')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<X size={13} />}
                disabled={pendingId !== null}
                onClick={() => { void respond(invite.playlistId, 'declined') }}
              >
                {musicText('music.playlist.decline_invite')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
