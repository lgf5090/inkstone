import { webcrypto } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoteLockSession } from '@shared/crypto'
import {
  memoPlaintext,
  openMemoBody,
  sealMemoBody,
  useMemoLock,
} from './memo-lock'

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  useMemoLock.setState({ userId: null, passphrase: null, sessions: {}, unlockedAt: {}, plaintext: {} })
})

async function sealMemo(passphrase: string, plaintext: string): Promise<string> {
  return (await NoteLockSession.create(passphrase)).seal(plaintext)
}

describe('memo reveal state', () => {
  it('keeps a revealed body in memory and clears its key and body on lock', async () => {
    const sealed = await sealMemo('tab passphrase', 'visible body')
    useMemoLock.getState().hydrate('user-1')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', sealed, 'tab passphrase', 30)
    expect(memoPlaintext('memo-1')).toBe('visible body')
    expect(useMemoLock.getState().sessions['memo-1']).toBeDefined()
    expect(sessionStorage.getItem('inkstone.memos.passphrase:user-1')).toBeNull()

    useMemoLock.getState().lock('memo-1')
    expect(memoPlaintext('memo-1')).toBeNull()
    expect(useMemoLock.getState().plaintext['memo-1']).toBeUndefined()
    expect(useMemoLock.getState().sessions['memo-1']).toBeUndefined()
    expect(useMemoLock.getState().passphrase).toBeNull()
    await expect(useMemoLock.getState().unlock('memo-1', sealed, 30))
      .rejects.toThrow('A passphrase is required to open this memo')
  })

  it('re-hides a reveal and clears its key when its minutes are over', async () => {
    const sealed = await sealMemo('tab passphrase', 'visible body')
    useMemoLock.getState().hydrate('user-1')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', sealed, 'tab passphrase', 30)
    useMemoLock.setState({ unlockedAt: { 'memo-1': Date.now() - 1 } })
    expect(useMemoLock.getState().plaintext['memo-1']).toBe('visible body')
    useMemoLock.getState().expire()
    expect(useMemoLock.getState().plaintext['memo-1']).toBeUndefined()
    expect(useMemoLock.getState().sessions['memo-1']).toBeUndefined()
    expect(useMemoLock.getState().unlockedAt['memo-1']).toBeUndefined()
  })

  it('clears every key and body on lockAll', async () => {
    const first = await sealMemo('first passphrase', 'first body')
    const second = await sealMemo('second passphrase', 'second body')
    useMemoLock.getState().hydrate('user-1')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', first, 'first passphrase', 30)
    await useMemoLock.getState().unlockWithPassphrase('memo-2', second, 'second passphrase', 30)
    useMemoLock.getState().lockAll()
    expect(useMemoLock.getState().plaintext).toEqual({})
    expect(useMemoLock.getState().sessions).toEqual({})
    expect(useMemoLock.getState().unlockedAt).toEqual({})
    expect(useMemoLock.getState().passphrase).toBeNull()
    await expect(useMemoLock.getState().unlock('memo-1', first, 30))
      .rejects.toThrow('A passphrase is required to open this memo')
  })

  it('keeps each memo on its own key after another memo is unlocked', async () => {
    const first = await sealMemo('first passphrase', 'first body')
    const second = await sealMemo('second passphrase', 'second body')
    useMemoLock.getState().hydrate('user-1')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', first, 'first passphrase', 30)
    const firstSession = useMemoLock.getState().sessions['memo-1']
    await useMemoLock.getState().unlockWithPassphrase('memo-2', second, 'second passphrase', 30)
    expect(useMemoLock.getState().sessions['memo-1']).toBe(firstSession)
    expect(useMemoLock.getState().sessions['memo-2']).not.toBe(firstSession)

    const resealed = await sealMemoBody('memo-1', 'edited first body')
    expect(await openMemoBody('first passphrase', resealed)).toBe('edited first body')
    await expect(openMemoBody('second passphrase', resealed))
      .rejects.toThrow('The passphrase did not open this memo')
    expect(await openMemoBody('second passphrase', second)).toBe('second body')
  })

  it('never restores or stores a plaintext passphrase in session storage', async () => {
    sessionStorage.setItem('inkstone.memos.passphrase:user-1', 'legacy passphrase')
    useMemoLock.getState().hydrate('user-1')
    expect(useMemoLock.getState().passphrase).toBeNull()
    expect(sessionStorage.getItem('inkstone.memos.passphrase:user-1')).toBeNull()

    const sealed = await sealMemo('only in memory', 'visible body')
    await useMemoLock.getState().unlockWithPassphrase('memo-1', sealed, 'only in memory', 30)
    expect(useMemoLock.getState().passphrase).toBe('only in memory')
    expect(sessionStorage.getItem('inkstone.memos.passphrase:user-1')).toBeNull()
    expect(localStorage.getItem('inkstone.memos.passphrase:user-1')).toBeNull()
  })
})
