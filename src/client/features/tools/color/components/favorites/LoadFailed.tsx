import { Button } from '../../../../../components/primitives'
import { t } from '../../../../../lib/i18n'

/**
 * A list the server refused, shown apart from a list that came back empty.
 *
 * Both used to render "nothing saved yet", which tells a reader on a flaky connection that their colors
 * are gone — and invites them to save the same hex a second time.
 */
export function LoadFailed({ onRetry, message }: { onRetry: () => void; message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-[var(--text-tertiary)]">
      <p className="text-[length:var(--text-14)]">{message ?? t('tools.color.favorites.load_failed')}</p>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </div>
  )
}