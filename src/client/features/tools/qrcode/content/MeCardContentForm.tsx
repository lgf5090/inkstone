import { Building2, Mail, Phone, UserRound } from 'lucide-react'
import { useQrCodeStore } from '../store'
import { Field, Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'

export function MeCardContentForm() {
  const mecardContent = useQrCodeStore((s) => s.mecardContent)
  const setMecardContent = useQrCodeStore((s) => s.setMecardContent)

  return (
    <div className="flex flex-col gap-3">
      <Field label={t('tools.qrcode.content.mecard_name')}>
        <Input
          value={mecardContent.name}
          onChange={(e) => setMecardContent({ name: e.target.value })}
          placeholder={t('tools.qrcode.content.mecard_name_placeholder')}
          leading={<UserRound size={15} className="text-[var(--text-tertiary)]" />}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('tools.qrcode.content.mecard_phone')}>
          <Input
            value={mecardContent.phone || ''}
            onChange={(e) => setMecardContent({ phone: e.target.value })}
            placeholder="13800000000"
            inputMode="tel"
            leading={<Phone size={15} className="text-[var(--text-tertiary)]" />}
          />
        </Field>
        <Field label={t('tools.qrcode.content.mecard_email')}>
          <Input
            type="email"
            value={mecardContent.email || ''}
            onChange={(e) => setMecardContent({ email: e.target.value })}
            placeholder="name@example.com"
            leading={<Mail size={15} className="text-[var(--text-tertiary)]" />}
          />
        </Field>
      </div>
      <Field label={t('tools.qrcode.content.mecard_company')}>
        <Input
          value={mecardContent.company || ''}
          onChange={(e) => setMecardContent({ company: e.target.value })}
          leading={<Building2 size={15} className="text-[var(--text-tertiary)]" />}
        />
      </Field>
      <Field label={t('tools.qrcode.content.mecard_address')}>
        <Input
          value={mecardContent.address || ''}
          onChange={(e) => setMecardContent({ address: e.target.value })}
        />
      </Field>
      <Field label={t('tools.qrcode.content.mecard_url')}>
        <Input
          value={mecardContent.url || ''}
          onChange={(e) => setMecardContent({ url: e.target.value })}
          placeholder="https://example.com"
        />
      </Field>
    </div>
  )
}