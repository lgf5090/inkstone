
import { sha256Hex, timingSafeEqual } from '../lib/encoding'

export * from './scriptshub-store-support'
export * from './scriptshub-revision-helpers'

import { ScriptsHubStoreAssets } from './scriptshub-store-assets'

export class ScriptsHubStore extends ScriptsHubStoreAssets {

  /** The publication route's own token check, isolated so the public route cannot borrow a session. */
  static async tokenMatches(token: string, hash: string | null): Promise<boolean> {
    if (!hash) return false
    return timingSafeEqual(await sha256Hex(token), hash)
  }
}
