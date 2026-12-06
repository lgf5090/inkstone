/**
 * A short path through the module, for the reader who has just added their first account.
 *
 * Every step is a sentence plus the screen that performs it; the dialog never writes anything.
 */
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { navigateToAddress } from '../../../../lib/app-history'
import { cloudflareScreenPath, type CloudflareScreen } from '../../cloudflare-address'
import { useCfT, type CloudflareMessageKey } from '../../i18n'

const STEPS: ReadonlyArray<{ screen: CloudflareScreen; labelKey: CloudflareMessageKey }> = [
  { screen: 'accounts', labelKey: 'cloudflare.dashboard.guide_step_accounts' },
  { screen: 'dns', labelKey: 'cloudflare.dashboard.guide_step_dns' },
  { screen: 'workers', labelKey: 'cloudflare.dashboard.guide_step_workers' },
  { screen: 'storage', labelKey: 'cloudflare.dashboard.guide_step_storage' },
  { screen: 'ai', labelKey: 'cloudflare.dashboard.guide_step_ai' },
]

export function GuideDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useCfT()
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('cloudflare.dashboard.guide_title')}
      width={520}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      <ol className="space-y-2">
        {STEPS.map((step, index) => (
          <li key={step.screen} className="flex items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-2">
            <span className="flex min-w-0 items-center gap-2 text-[length:var(--text-12)] text-[var(--text-primary)]">
              <span aria-hidden="true" className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[length:var(--text-10)] font-semibold text-[var(--accent-on-soft)]">
                {index + 1}
              </span>
              <span>{t(step.labelKey)}</span>
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onClose()
                navigateToAddress(cloudflareScreenPath(step.screen))
              }}
            >
              {t('cloudflare.dashboard.guide_open')}
            </Button>
          </li>
        ))}
      </ol>
    </Modal>
  )
}
