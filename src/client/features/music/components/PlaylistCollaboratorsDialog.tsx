import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Trash2 } from 'lucide-react'
import type { MusicPlaylist, MusicPlaylistMember } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { musicApi } from '../api'
import { useMusicLibrary } from '../store/library'
import { musicText } from './labels'

export function PlaylistCollaboratorsDialog({ playlist, open, onClose }: {
  playlist: MusicPlaylist
  open: boolean
  onClose: () => void
}): ReactElement {
  const [members, setMembers] = useState<MusicPlaylistMember[] | null>(null)
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const invitePlaylistMember = useMusicLibrary((state) => state.invitePlaylistMember)
  const removePlaylistMember = useMusicLibrary((state) => state.removePlaylistMember)

  useEffect(() => {
    if (!open) return
    let active = true
    setMembers(null)
    setUsername('')
    setError(null)
    void musicApi.playlistMembers(playlist.id).then((answer) => {
      if (active) setMembers(answer.members)
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { active = false }
  }, [open, playlist.id])

  const invite = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const value = username.trim()
    if (!value) return
    setBusy(true)
    setError(null)
    try {
      if (!(await invitePlaylistMember(playlist.id, value))) throw new Error(musicText('music.library.error.collaboration'))
      const answer = await musicApi.playlistMembers(playlist.id)
      setMembers(answer.members)
      setUsername('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (memberId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (!(await removePlaylistMember(playlist.id, memberId))) throw new Error(musicText('music.library.error.collaboration'))
      setMembers((current) => current?.filter((member) => member.userId !== memberId) ?? current)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose() }}
      title={musicText('music.playlist.collaborators_title', { name: playlist.name })}
      description={musicText('music.playlist.collaborators_hint')}
      width={520}
      dismissible={!busy}
    >
      <div className="flex flex-col gap-4">
        <form className="flex flex-col gap-2" onSubmit={(event) => { void invite(event) }}>
          <Field label={musicText('music.playlist.invite_username')} required>
            <Input
              value={username}
              maxLength={32}
              autoComplete="off"
              placeholder={musicText('music.playlist.invite_username_placeholder')}
              onChange={(event) => setUsername(event.target.value)}
            />
          </Field>
          <div className="flex justify-end">
            <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!username.trim()}>
              {musicText('music.playlist.invite')}
            </Button>
          </div>
        </form>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {members === null && !error && (
          <p role="status" className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('common.loading')}</p>
        )}
        {members?.length === 0 && (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.playlist.collaborators_empty')}</p>
        )}
        {members && members.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label={musicText('music.playlist.collaborators')}>
            {members.map((member) => (
              <li key={member.userId} className="flex min-w-0 items-center gap-3 rounded-[var(--r-md)] px-2 py-1.5 hover:bg-[var(--bg-hover)]">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--text-13)] text-[var(--text-primary)]">{member.username}</p>
                  <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {musicText(`music.playlist.member_status.${member.status}`)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={14} />}
                  disabled={busy}
                  aria-label={musicText('music.playlist.remove_member', { name: member.username })}
                  onClick={() => { void remove(member.userId) }}
                >
                  {musicText('music.playlist.remove_member_short')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
