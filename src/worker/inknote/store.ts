
import { ApiError } from '../lib/errors'
import { acquireLease } from '../lib/lease'

export { paperFromRow, toNoteMeta, toTemplate, INKNOTE_PAGE_SIZE_LIMITS } from './inknote-store-support'
export type { InknotePageDto } from './inknote-store-support'

import { InknoteStorePages } from './inknote-store-pages'

export class InknoteStore extends InknoteStorePages {

  noteLease(noteId: string) {
    return acquireLease(this.db, `inknote-save:${this.userId}:${noteId}`, 2 * 60 * 1000, 'This note is being saved elsewhere. Try again.')
  }

  async assertAsset(id: string): Promise<void> {
    const asset = await this.db.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id).first()
    if (!asset) throw ApiError.badRequest('Unknown asset')
  }
}
