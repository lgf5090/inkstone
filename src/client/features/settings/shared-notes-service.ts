/**
 * The published links the shared-notes settings list can revoke.
 *
 * Only the revoke is asked for here: the list itself is read by the share hub, and the settings page
 * is where a reader goes to take one down.
 */
import { api } from '../../lib/api'

export const sharedNotesService = {
  revoke: api.share.remove,
}
