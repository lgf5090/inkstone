import type { GithubStore } from './store'
import type { CollectionKey } from './github-store-runtime'

/** Store accessors shared by GitHub action factories. */
export interface GithubActionContext {
  set: (partial: Partial<GithubStore> | ((state: GithubStore) => Partial<GithubStore>)) => void
  get: () => GithubStore
  reconcile: (collections: readonly CollectionKey[]) => Promise<void>
}
