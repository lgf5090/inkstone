import type { RedirectHop, ResponseResult } from '@shared/development/api-tester/types'
import { t } from '../../../../lib/i18n'

/** The response's headers, as the wire sent them. */
export function ResponseHeadersView({
  headers,
  redirects,
}: {
  headers: ResponseResult['headers']
  redirects?: RedirectHop[]
}) {
  return (
    <div className="h-full overflow-y-auto overscroll-contain p-2 font-mono text-[length:var(--text-11)]">
      {redirects && redirects.length > 0 && (
        <section className="mb-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2">
          <h3 className="mb-1 font-sans text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
            {t('development.apitester.redirect_chain')}
          </h3>
          <ol className="space-y-1">
            {redirects.map((hop, index) => (
              <li key={`${hop.url}-${index}`} className="break-all">
                <span className="mr-1 font-semibold text-[var(--text-secondary)]">{hop.status}</span>
                <span className="text-[var(--text-tertiary)]">{hop.url}</span>
                <span aria-hidden="true" className="px-1 text-[var(--text-quaternary)]">→</span>
                <span className="text-[var(--text-secondary)]">{hop.location}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {headers.length === 0 ? (
        <p className="text-[var(--text-tertiary)]">{t('development.apitester.no_headers')}</p>
      ) : (
        headers.map((header, index) => (
          <div
            key={`${header.key}-${index}`}
            className="flex gap-2 border-b border-[var(--border-subtle)] py-1"
          >
            <span className="w-32 shrink-0 font-semibold text-[var(--text-tertiary)] sm:w-44">
              {header.key}
            </span>
            <span className="min-w-0 break-all text-[var(--text-secondary)]">{header.value}</span>
          </div>
        ))
      )}
    </div>
  )
}

/** The cookies the relay read out of the response. */
export function ResponseCookiesView({ cookies }: { cookies: ResponseResult['cookies'] }) {
  const list = cookies ?? []
  if (list.length === 0) {
    return (
      <div className="h-full overflow-y-auto overscroll-contain p-2 text-[length:var(--text-11)]">
        <p className="text-[var(--text-tertiary)]">{t('development.apitester.no_cookies')}</p>
      </div>
    )
  }
  return (
    <div className="h-full overflow-y-auto overscroll-contain p-2 text-[length:var(--text-11)]">
      <div className="grid gap-2 sm:grid-cols-2">
        {list.map((cookie, index) => (
          <div
            key={`${cookie.name}-${index}`}
            className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 font-mono"
          >
            <div className="break-all">
              <span className="text-[var(--text-tertiary)]">
                {t('development.apitester.key_name')}:
              </span>{' '}
              <span className="text-[var(--text-primary)]">{cookie.name}</span>
            </div>
            <div className="break-all">
              <span className="text-[var(--text-tertiary)]">
                {t('development.apitester.key_value')}:
              </span>{' '}
              <span className="text-[var(--text-primary)]">{cookie.value}</span>
            </div>
            {cookie.domain && (
              <div className="break-all">
                <span className="text-[var(--text-tertiary)]">
                  {t('development.apitester.cookie_domain')}:
                </span>{' '}
                <span className="text-[var(--text-secondary)]">{cookie.domain}</span>
              </div>
            )}
            {cookie.path && (
              <div className="break-all">
                <span className="text-[var(--text-tertiary)]">
                  {t('development.apitester.cookie_path')}:
                </span>{' '}
                <span className="text-[var(--text-secondary)]">{cookie.path}</span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
