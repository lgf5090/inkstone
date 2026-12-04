/**
 * What the settings pages change about signing in.
 *
 * A page asks this module rather than the transport: the two-factor tab needs five route names, the
 * account tab one, and both are about the same credentials. Keeping them here means a page never
 * imports `lib/api` and the route shape lives beside the only feature that uses it.
 */
import { api } from '../../lib/api'

export const accountService = {
  setPassword: api.auth.setPassword,
  totp: api.auth.totp,
}
