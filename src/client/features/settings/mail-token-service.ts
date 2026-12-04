/**
 * The address a reader forwards mail to when a message should become a task.
 *
 * One token per account: the page reads it, mints it when missing, and revokes it. Keeping the three
 * calls together is what makes "the address shown" and "the address revoked" the same thing.
 */
import { api } from '../../lib/api'

export const mailTokenService = api.todos.mailToken
