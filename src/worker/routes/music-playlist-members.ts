/** Owner-managed collaborators and the invitee's own accept/decline/leave actions. */
import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { checkRateLimit, createMinuteBudget } from '../lib/rate-limit'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { readJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { MusicStore } from '../music/store'
import { getMusicListeningRoom, notifyMusicListeningRoomUser } from '../music/listening-room'
import {
  findMemberAccount,
  inviteMember,
  leavePlaylist,
  listMembers,
  removeMember,
  respondToInvite,
} from '../music/playlist-members'

const BODY_LIMIT = 8 * 1024
const USERNAME_PATTERN = /^[a-z0-9_-]{3,32}$/i
const WRITE_LIMIT = 60
const WRITE_MESSAGE = 'Too many collaboration changes. Try again in a minute.'
const writeBudget = createMinuteBudget(WRITE_LIMIT, WRITE_MESSAGE)

async function meterWrite(c: Context<AppBindings>, userId: string): Promise<void> {
  writeBudget(userId)
  await spendCrossIsolateBudget(c.env, `music:playlist-members:${userId}`, WRITE_LIMIT, WRITE_MESSAGE)
}

export const musicPlaylistMemberRoutes = new Hono<AppBindings>()
musicPlaylistMemberRoutes.use('*', requireAuth)

function playlistId(value: string | undefined): string {
  if (!value || value.length > 128) throw ApiError.notFound('That playlist does not exist')
  return value
}

async function ownedPlaylist(c: Context<AppBindings>, id: string): Promise<void> {
  const playlist = await new MusicStore(c.env.DB, c.get('userId')).getPlaylist(id)
  if (!playlist) throw ApiError.notFound('That playlist does not exist')
}

musicPlaylistMemberRoutes.get('/playlists/:id/members', async (c) => {
  const id = playlistId(c.req.param('id'))
  await ownedPlaylist(c, id)
  return c.json({ members: await listMembers(c.env.DB, c.get('userId'), id) })
})

musicPlaylistMemberRoutes.post('/playlists/:id/members', async (c) => {
  const ownerId = c.get('userId')
  await meterWrite(c, ownerId)
  const id = playlistId(c.req.param('id'))
  await ownedPlaylist(c, id)
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const username = typeof body.username === 'string' ? body.username.trim() : ''
  if (!USERNAME_PATTERN.test(username)) {
    throw ApiError.badRequest('username must contain 3-32 letters, numbers, underscores, or hyphens')
  }
  const budget = checkRateLimit(`music-invite:${ownerId}:${id}:${username.toLowerCase()}`, 3, 10 * 60 * 1000)
  if (!budget.ok) throw new ApiError(429, 'too_many_attempts', 'Too many invitations for this account. Try again later.')
  const member = await findMemberAccount(c.env.DB, username)
  // Unknown usernames and self-invites have the same response as a delivered invitation.
  if (member && member.id !== ownerId) await inviteMember(c.env.DB, ownerId, id, member.id, Date.now())
  return c.json({ invited: true }, 202)
})

musicPlaylistMemberRoutes.delete('/playlists/:id/members/:memberId', async (c) => {
  const ownerId = c.get('userId')
  await meterWrite(c, ownerId)
  const id = playlistId(c.req.param('id'))
  const memberId = playlistId(c.req.param('memberId'))
  await ownedPlaylist(c, id)
  if (await removeMember(c.env.DB, ownerId, id, memberId) === 0) throw ApiError.notFound('Member not found')
  const room = await getMusicListeningRoom(c.env.DB, ownerId, id)
  if (room) {
    await notifyMusicListeningRoomUser(c.env, memberId, id, room.revision, c.req.header('X-Inkstone-Origin') ?? null)
  }
  return c.json({ ok: true })
})

musicPlaylistMemberRoutes.post('/playlist-invitations/:playlistId/response', async (c) => {
  const memberId = c.get('userId')
  await meterWrite(c, memberId)
  const id = playlistId(c.req.param('playlistId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  if (body.status !== 'accepted' && body.status !== 'declined') {
    throw ApiError.badRequest('status must be accepted or declined')
  }
  if (await respondToInvite(c.env.DB, id, memberId, body.status, Date.now()) === 0) {
    throw ApiError.notFound('Invitation not found')
  }
  return c.json({ ok: true })
})

musicPlaylistMemberRoutes.delete('/playlist-invitations/:playlistId', async (c) => {
  const memberId = c.get('userId')
  await meterWrite(c, memberId)
  const id = playlistId(c.req.param('playlistId'))
  if (await leavePlaylist(c.env.DB, id, memberId) === 0) throw ApiError.notFound('Membership not found')
  return c.json({ ok: true })
})
