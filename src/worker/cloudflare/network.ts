/**
 * The read shapes and the write calls for the four network surfaces added in Phase 2.
 *
 * Cloudflare returns much more than each table shows; every converter here keeps the fields the
 * screen actually draws. Missing values stay `null`/`''` instead of becoming a plausible default,
 * because "Cloudflare did not say" and "Cloudflare said zero" are different answers. Writes are
 * only the create/delete pairs the screens expose; a reader never gets a half-implemented editor.
 */

export * from './network-load-balancers'
export * from './network-redirects'
export * from './network-email'
export * from './network-snippets'
