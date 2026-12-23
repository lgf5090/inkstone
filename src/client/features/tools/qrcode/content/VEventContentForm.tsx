import { CalendarDays, MapPin } from 'lucide-react'
import { useQrCodeStore } from '../store'
import { Field, Input, Textarea } from '../../../../components/form'
import { t } from '../../../../lib/i18n'

export function VEventContentForm() {
  const veventContent = useQrCodeStore((s) => s.veventContent)
  const setVeventContent = useQrCodeStore((s) => s.setVeventContent)

  return (
    <div className="flex flex-col gap-3">
      <Field label={t('tools.qrcode.content.vevent_title')}>
        <Input
          value={veventContent.title}
          onChange={(e) => setVeventContent({ title: e.target.value })}
          placeholder={t('tools.qrcode.content.vevent_title_placeholder')}
          leading={<CalendarDays size={15} className="text-[var(--text-tertiary)]" />}
        />
      </Field>
      <Field label={t('tools.qrcode.content.vevent_location')}>
        <Input
          value={veventContent.location || ''}
          onChange={(e) => setVeventContent({ location: e.target.value })}
          placeholder={t('tools.qrcode.content.vevent_location_placeholder')}
          leading={<MapPin size={15} className="text-[var(--text-tertiary)]" />}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('tools.qrcode.content.vevent_start')}>
          <Input
            type="datetime-local"
            value={veventContent.start || ''}
            onChange={(e) => setVeventContent({ start: e.target.value })}
          />
        </Field>
        <Field label={t('tools.qrcode.content.vevent_end')}>
          <Input
            type="datetime-local"
            value={veventContent.end || ''}
            onChange={(e) => setVeventContent({ end: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t('tools.qrcode.content.vevent_description')}>
        <Textarea
          rows={2}
          value={veventContent.description || ''}
          onChange={(e) => setVeventContent({ description: e.target.value })}
          placeholder={t('tools.qrcode.content.vevent_description_placeholder')}
        />
      </Field>
    </div>
  )
}