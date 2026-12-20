/**
 * AI Gateway logpush: whether the selected gateway forwards logs to the reader's logpush job.
 */
import { Badge } from '../../../../../components/primitives'
import type { PlatformGateway } from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { AiPanel } from '../AiPanel'

export function LogpushSection({ gateway }: { gateway: PlatformGateway }) {
  const t = useCfT()
  return (
    <AiPanel title={t('cloudflare.ai_platform.section_logpush')} bodyClassName="space-y-2">
      <p className="flex items-center gap-2 text-[length:var(--text-12-5)] text-[var(--text-primary)]">
        <Badge tone={gateway.logpush ? 'success' : 'neutral'}>{gateway.logpush ? 'on' : 'off'}</Badge>
        {gateway.logpush ? t('cloudflare.ai_platform.logpush_on') : t('cloudflare.ai_platform.logpush_off')}
      </p>
      {gateway.logpush_public_key ? (
        <p className="break-all font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{gateway.logpush_public_key}</p>
      ) : null}
      <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.logpush_note')}</p>
    </AiPanel>
  )
}
