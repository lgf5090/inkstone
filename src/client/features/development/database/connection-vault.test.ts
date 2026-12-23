import { describe, expect, it } from 'vitest'
import { decryptVault, encryptVault } from './connection-vault'

describe('connection vault', () => {
  it('round-trips metadata with a password and rejects wrong passwords', async () => {
    const metadata = {
      c1: { group: 'prod', color: 'danger' as const, environment: 'production', lastUsedAt: 12, health: null },
    }
    const encrypted = await encryptVault(metadata, 'correct-horse')
    expect(encrypted).not.toContain('prod')
    const decrypted = await decryptVault(encrypted, 'correct-horse')
    expect(decrypted.metadata.c1).toMatchObject({ group: 'prod', color: 'danger', environment: 'production' })
    await expect(decryptVault(encrypted, 'wrong-password')).rejects.toThrow('WrongPassword')
  })

  it('rejects weak passwords and malformed files', async () => {
    await expect(encryptVault({}, 'short')).rejects.toThrow('WeakPassword')
    await expect(decryptVault('not-json', 'correct-horse')).rejects.toThrow('InvalidVault')
  })
})