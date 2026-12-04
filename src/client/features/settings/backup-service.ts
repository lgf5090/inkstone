/**
 * The backup routes the settings page drives: targets, their live test, and a run.
 *
 * Names stay the route's own (`patch`, `test`, `run`) because the page's rows are a direct view of
 * those fields — wrapping each in a second verb would only make the reader translate twice.
 */
import { api } from '../../lib/api'

export const backupService = api.backup
