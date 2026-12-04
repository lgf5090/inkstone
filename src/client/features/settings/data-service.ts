/**
 * Export, import, clipping and the housekeeping the data page offers.
 *
 * These four routes come from three groups on the server (transfer, files, notes) but one decision
 * for the reader: "take my library out, put it back, clean up what is left". The page's own verbs are
 * what this module names, so a rename on one route cannot leak a transport word into the UI.
 */
import { api } from '../../lib/api'

export const dataService = {
  saveTransfer: api.transfer.save,
  shardTransfer: api.transfer.shard,
  importTransfer: api.transfer.import,
  pruneFiles: api.files.prune,
  clipUrl: api.notes.clipUrl,
  createNote: api.notes.create,
  rebuildDerived: api.notes.rebuildDerived,
  reindexSearch: api.reindex,
}
