import type { createAutoBackup } from './auto-backup'
import type { createInknoteStoreHelpers } from './inknote-store-helpers'
import type { InknoteState } from './store-types'

/** Store writer exposed to Inknote action factories. */
export type InknoteSet = (partial: Partial<InknoteState> | ((state: InknoteState) => Partial<InknoteState>)) => void
/** Store reader exposed to Inknote action factories. */
export type InknoteGet = () => InknoteState
type InknoteHelpers = ReturnType<typeof createInknoteStoreHelpers>

/** Shared state, persistence helpers and auto-backup runtime for Inknote action factories. */
export interface InknoteActionContext extends InknoteHelpers {
  set: InknoteSet
  get: InknoteGet
  autoBackup: ReturnType<typeof createAutoBackup>
}
