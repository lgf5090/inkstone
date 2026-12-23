/** Associated data for one sealed account field: binds ciphertext to both row id and column name. */
export type SealedAccountField = 'title' | 'username' | 'password' | 'link' | 'remark' | 'totpSecret'

export function sealedAad(accountId: string, field: SealedAccountField | string): string {
  return `${field}:${accountId}`
}