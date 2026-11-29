import { create } from 'zustand'
import { NoteLockError, NoteLockSession, isNoteLockEnvelope, saltOfEnvelope } from '@shared/crypto'

const PASSPHRASE_PREFIX = 'inkstone.memos.passphrase:'
const UNLOCK_PREFIX = 'inkstone.memos.unlocked:'

interface MemoLockState {
  userId: string | null
  /** The latest in-memory passphrase, used only as a hint by the existing reveal controls. */
  passphrase: string | null
  /** Each memo owns the derived key that opened or created its sealed body. */
  sessions: Record<string, NoteLockSession>
  /** memo id → epoch ms at which the reveal expires (0 = until the tab closes). */
  unlockedAt: Record<string, number>
  plaintext: Record<string, string>
  hydrate: (userId: string | null) => void
  rememberMemoSession: (memoId: string, session: NoteLockSession, passphrase: string) => void
  unlock: (memoId: string, ciphertext: string, ttlMinutes: number) => Promise<void>
  unlockWithPassphrase: (memoId: string, ciphertext: string, passphrase: string, ttlMinutes: number) => Promise<void>
  lock: (memoId: string) => void
  lockAll: () => void
  expire: () => void
}

function storageKey(prefix: string, userId: string): string {
  return `${prefix}${userId}`
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.sessionStorage?.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    // Corrupt or unavailable session storage only discards optional reveal timestamps.
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    globalThis.sessionStorage?.setItem(key, JSON.stringify(value))
  } catch {
    // Reveal timestamps are optional; the in-memory lock remains authoritative when storage refuses.
  }
}

function clearStoredPassphrase(userId: string): void {
  try {
    globalThis.sessionStorage?.removeItem(storageKey(PASSPHRASE_PREFIX, userId))
  } catch {
    // Storage may be unavailable in private mode; no passphrase is read or written by this store.
  }
}

function expiresAt(ttlMinutes: number): number {
  return ttlMinutes > 0 ? Date.now() + ttlMinutes * 60 * 1000 : 0
}

function isFresh(at: number | undefined): boolean {
  return typeof at === 'number' && (at === 0 || at > Date.now())
}

async function openSessionBody(session: NoteLockSession, ciphertext: string): Promise<string> {
  if (!isNoteLockEnvelope(ciphertext)) throw new Error('This memo does not carry a readable sealed body')
  try {
    return await session.open(ciphertext)
  } catch (error) {
    if (error instanceof NoteLockError) {
      throw new Error('The passphrase did not open this memo', { cause: error })
    }
    throw error
  }
}

/** Open a sealed memo with a one-off session, keeping the memo reader's established error copy. */
export async function openMemoBody(passphrase: string, ciphertext: string): Promise<string> {
  const trimmed = passphrase.trim()
  if (!trimmed) throw new Error('A passphrase is required to open a sealed memo')
  if (!isNoteLockEnvelope(ciphertext)) throw new Error('This memo does not carry a readable sealed body')
  const salt = saltOfEnvelope(ciphertext)!
  return openSessionBody(await NoteLockSession.create(trimmed, { salt }), ciphertext)
}

export interface MemoSeal {
  contentCipher: string
  session: NoteLockSession
}

export async function createMemoSeal(passphrase: string, plaintext: string): Promise<MemoSeal> {
  const session = await NoteLockSession.create(passphrase)
  return { contentCipher: await session.seal(plaintext), session }
}

export const useMemoLock = create<MemoLockState>((set, get) => ({
  userId: null,
  passphrase: null,
  sessions: {},
  unlockedAt: {},
  plaintext: {},

  hydrate(userId) {
    if (get().userId === userId) return
    if (!userId) {
      set({ userId: null, passphrase: null, sessions: {}, unlockedAt: {}, plaintext: {} })
      return
    }
    clearStoredPassphrase(userId)
    const unlockedAt = readJson<Record<string, number>>(storageKey(UNLOCK_PREFIX, userId), {})
    const fresh = Object.fromEntries(Object.entries(unlockedAt).filter(([, at]) => isFresh(at)))
    set({ userId, passphrase: null, sessions: {}, unlockedAt: fresh, plaintext: {} })
  },

  rememberMemoSession(memoId, session, passphrase) {
    set({
      passphrase: passphrase.trim(),
      sessions: { ...get().sessions, [memoId]: session },
    })
  },

  async unlock(memoId, ciphertext, ttlMinutes) {
    if (!get().userId) throw new Error('No account is signed in')
    const plaintext = await openMemoWithSession(memoId, ciphertext)
    const at = expiresAt(ttlMinutes)
    const unlockedAt = { ...get().unlockedAt, [memoId]: at }
    writeJson(storageKey(UNLOCK_PREFIX, get().userId!), unlockedAt)
    set({ unlockedAt, plaintext: { ...get().plaintext, [memoId]: plaintext } })
  },

  async unlockWithPassphrase(memoId, ciphertext, passphrase, ttlMinutes) {
    const userId = get().userId
    if (!userId) throw new Error('No account is signed in')
    const trimmed = passphrase.trim()
    if (!trimmed) throw new Error('A passphrase is required to open a sealed memo')
    if (!isNoteLockEnvelope(ciphertext)) throw new Error('This memo does not carry a readable sealed body')
    const session = await NoteLockSession.fromEnvelope(trimmed, ciphertext)
    const plaintext = await openSessionBody(session, ciphertext)
    const at = expiresAt(ttlMinutes)
    const unlockedAt = { ...get().unlockedAt, [memoId]: at }
    writeJson(storageKey(UNLOCK_PREFIX, userId), unlockedAt)
    set({
      passphrase: passphrase.trim(),
      sessions: { ...get().sessions, [memoId]: session },
      unlockedAt,
      plaintext: { ...get().plaintext, [memoId]: plaintext },
    })
  },

  lock(memoId) {
    const { [memoId]: _removed, ...plaintext } = get().plaintext
    const { [memoId]: _at, ...unlockedAt } = get().unlockedAt
    const { [memoId]: _session, ...sessions } = get().sessions
    const userId = get().userId
    if (userId) writeJson(storageKey(UNLOCK_PREFIX, userId), unlockedAt)
    set({
      unlockedAt,
      plaintext,
      sessions,
      ...(Object.keys(sessions).length === 0 ? { passphrase: null } : {}),
    })
  },

  lockAll() {
    const userId = get().userId
    if (userId) {
      writeJson(storageKey(UNLOCK_PREFIX, userId), {})
      clearStoredPassphrase(userId)
    }
    set({ passphrase: null, sessions: {}, unlockedAt: {}, plaintext: {} })
  },

  expire() {
    const userId = get().userId
    const unlockedAt = get().unlockedAt
    const stale = Object.keys(unlockedAt).filter((memoId) => !isFresh(unlockedAt[memoId]))
    if (stale.length === 0) return
    const nextAt = { ...unlockedAt }
    const nextPlain = { ...get().plaintext }
    const nextSessions = { ...get().sessions }
    for (const memoId of stale) {
      delete nextAt[memoId]
      delete nextPlain[memoId]
      delete nextSessions[memoId]
    }
    if (userId) writeJson(storageKey(UNLOCK_PREFIX, userId), nextAt)
    set({
      unlockedAt: nextAt,
      plaintext: nextPlain,
      sessions: nextSessions,
      ...(Object.keys(nextSessions).length === 0 ? { passphrase: null } : {}),
    })
  },
}))

export function memoHasSession(memoId: string): boolean {
  return useMemoLock.getState().sessions[memoId] !== undefined
}

export async function openMemoWithSession(memoId: string, ciphertext: string): Promise<string> {
  const session = useMemoLock.getState().sessions[memoId]
  if (!session) throw new Error('A passphrase is required to open this memo')
  return openSessionBody(session, ciphertext)
}

export async function sealMemoBody(memoId: string, plaintext: string): Promise<string> {
  const session = useMemoLock.getState().sessions[memoId]
  if (!session) throw new Error('A passphrase is required to open this memo')
  return session.seal(plaintext)
}

/** The decrypted body when this memo is revealed, or null while it stays sealed. */
export function memoPlaintext(memoId: string): string | null {
  const state = useMemoLock.getState()
  if (!state.sessions[memoId] || !isFresh(state.unlockedAt[memoId])) return null
  return state.plaintext[memoId] ?? null
}

export function memoIsRevealed(memoId: string): boolean {
  const state = useMemoLock.getState()
  return state.sessions[memoId] !== undefined
    && isFresh(state.unlockedAt[memoId])
    && state.plaintext[memoId] !== undefined
}
