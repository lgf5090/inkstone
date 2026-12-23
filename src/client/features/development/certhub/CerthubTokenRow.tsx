import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button } from '../../../components/primitives'
import type { CerthubTokenView } from '../../../../shared/development/certhub/types'
import { formatDate } from './CerthubShared'

export function TokenRow({ token, onRevoke, onRotate }: { token: CerthubTokenView; onRevoke: (id: string) => void; onRotate?: (id: string) => void }) {
  const now = Date.now()
  const revoked = token.revokedAt !== null
  const expired = token.expiresAt !== null && token.expiresAt <= now
  const expiringSoon = token.expiresAt !== null && !expired && token.expiresAt - now <= 7 * 24 * 60 * 60 * 1000
  return (
    <div className={cn('rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]', (revoked || expired) && 'opacity-60')}>
      <div className="flex items-center justify-between gap-2">
        <span className={cn('min-w-0 truncate', revoked || expired ? 'text-[var(--text-tertiary)] line-through' : 'text-[var(--text-primary)]')}>{token.name} · {token.prefix}…</span>
        {revoked
          ? <span className="shrink-0 text-[var(--text-quaternary)]">{t('development.certhub.settings.token_revoked_at', { time: formatDate(token.revokedAt) })}</span>
          : (
            <div className="flex shrink-0 items-center gap-1">
              {expired ? <span className="text-[var(--warning)]">{t('development.certhub.settings.token_expired_at', { time: formatDate(token.expiresAt) })}</span> : null}
              {onRotate && !expired ? <Button size="sm" variant="ghost" onClick={() => onRotate(token.id)}>{t('development.certhub.settings.token_rotate')}</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => onRevoke(token.id)}>{t('development.certhub.settings.token_revoke')}</Button>
            </div>
          )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        {token.scopes.map((scope) => (
          <span key={scope} className="rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[var(--text-quaternary)]">{t(`development.certhub.scope.${scope.replace('-', '_')}` as never)}</span>
        ))}
        {token.expiresAt && !expired ? (
          <span className={cn(expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]')}>
            · {t(expiringSoon ? 'development.certhub.settings.token_expiring_soon' : 'development.certhub.settings.token_expires', { time: formatDate(token.expiresAt) })}
          </span>
        ) : null}
      </div>
      {token.lastUsedAt ? <div className="mt-1 text-[var(--text-quaternary)]">{t('development.certhub.settings.token_last_used', { time: formatDate(token.lastUsedAt) })}</div> : null}
    </div>
  )
}