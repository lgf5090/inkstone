/** Playlist invitations and the editor access granted when an invitee accepts. */
import type { MusicPlaylistInvite, MusicPlaylistMember } from '@shared/music/model'

interface MemberRow {
  user_id: string
  username: string
  name: string
  role: string
  status: string
  created_at: number
}

interface InviteRow {
  playlist_id: string
  playlist_name: string
  owner_id: string
  owner_name: string
  created_at: number
}

export async function findMemberAccount(
  db: D1Database,
  username: string,
): Promise<{ id: string; username: string; name: string } | null> {
  return db.prepare('SELECT id, username, name FROM users WHERE lower(username) = lower(?) LIMIT 1')
    .bind(username).first<{ id: string; username: string; name: string }>()
}

export async function listMembers(db: D1Database, ownerId: string, playlistId: string): Promise<MusicPlaylistMember[]> {
  const { results } = await db.prepare(
    `SELECT m.user_id, u.username, u.name, m.role, m.status, m.created_at
       FROM music_playlist_member m JOIN users u ON u.id = m.user_id
      WHERE m.owner_user_id = ?1 AND m.playlist_id = ?2
      ORDER BY m.created_at ASC, m.user_id ASC`,
  ).bind(ownerId, playlistId).all<MemberRow>()
  return (results ?? []).map((row) => ({
    userId: row.user_id,
    username: row.username,
    name: row.status === 'accepted' ? row.name : '',
    role: 'editor',
    status: row.status === 'accepted' || row.status === 'declined' ? row.status : 'pending',
    createdAt: Number(row.created_at),
  }))
}

/** A repeated invite reopens a declined invitation but never changes a decided accepted one. */
export async function inviteMember(
  db: D1Database,
  ownerId: string,
  playlistId: string,
  memberId: string,
  now: number,
): Promise<void> {
  await db.prepare(
    `INSERT INTO music_playlist_member
       (owner_user_id, playlist_id, user_id, role, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'editor', 'pending', ?4, ?4)
     ON CONFLICT(owner_user_id, playlist_id, user_id) DO UPDATE SET
       status = CASE WHEN music_playlist_member.status = 'declined' THEN 'pending' ELSE music_playlist_member.status END,
       updated_at = excluded.updated_at`,
  ).bind(ownerId, playlistId, memberId, now).run()
}

export async function removeMember(db: D1Database, ownerId: string, playlistId: string, memberId: string): Promise<number> {
  const result = await db.prepare(
    'DELETE FROM music_playlist_member WHERE owner_user_id = ?1 AND playlist_id = ?2 AND user_id = ?3',
  ).bind(ownerId, playlistId, memberId).run()
  return result.meta.changes ?? 0
}

export async function respondToInvite(
  db: D1Database,
  playlistId: string,
  memberId: string,
  status: 'accepted' | 'declined',
  now: number,
): Promise<number> {
  const result = await db.prepare(
    `UPDATE music_playlist_member SET status = ?1, updated_at = ?2
      WHERE playlist_id = ?3 AND user_id = ?4 AND status = 'pending'`,
  ).bind(status, now, playlistId, memberId).run()
  return result.meta.changes ?? 0
}

/** Leave an accepted playlist, or withdraw an invitation before answering it. */
export async function leavePlaylist(db: D1Database, playlistId: string, memberId: string): Promise<number> {
  const result = await db.prepare(
    'DELETE FROM music_playlist_member WHERE playlist_id = ?1 AND user_id = ?2',
  ).bind(playlistId, memberId).run()
  return result.meta.changes ?? 0
}

export async function listInvites(db: D1Database, memberId: string): Promise<MusicPlaylistInvite[]> {
  const { results } = await db.prepare(
    `SELECT p.id AS playlist_id, p.name AS playlist_name, u.id AS owner_id,
            COALESCE(NULLIF(u.name, ''), u.username) AS owner_name, m.created_at
       FROM music_playlist_member m
       JOIN music_playlist p ON p.id = m.playlist_id AND p.user_id = m.owner_user_id
       JOIN users u ON u.id = m.owner_user_id
      WHERE m.user_id = ?1 AND m.status = 'pending'
      ORDER BY m.created_at DESC, m.playlist_id ASC`,
  ).bind(memberId).all<InviteRow>()
  return (results ?? []).map((row) => ({
    playlistId: row.playlist_id,
    playlistName: row.playlist_name,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    createdAt: Number(row.created_at),
  }))
}
