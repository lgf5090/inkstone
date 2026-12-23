import type { Env } from '../../env'

/**
 * Test-only ACME/DNS overrides bypass TLS and point at local mocks. A production bundle must never
 * run with them, even if a variable is left behind in the deployment settings.
 */
export function assertCerthubTestOverridesAllowed(env: Env): void {
  const meta = import.meta as ImportMeta & { env?: { PROD?: boolean | string } }
  if (meta.env?.PROD !== true && meta.env?.PROD !== 'true') return
  if (env.CERTHUB_ALLOW_INSECURE_ACME === '1' || env.CERTHUB_DOH_ENDPOINT || env.CERTHUB_ACME_DIRECTORY) {
    throw new Error('CERTHUB test overrides are disabled in production builds')
  }
}