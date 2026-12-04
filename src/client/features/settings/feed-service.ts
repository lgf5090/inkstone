/**
 * The task-digest feed's own routes: list, mint, revoke.
 *
 * A feed is a calendar URL the reader subscribes to elsewhere, so these three calls belong to the page
 * that shows that address; the to-do app never asks for them.
 */
import { api } from '../../lib/api'

export const feedService = api.todos.feed
