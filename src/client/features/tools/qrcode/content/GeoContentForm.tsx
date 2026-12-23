import { MapPin } from 'lucide-react'
import { useQrCodeStore } from '../store'
import { Field, Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'

export function GeoContentForm() {
  const geoContent = useQrCodeStore((s) => s.geoContent)
  const setGeoContent = useQrCodeStore((s) => s.setGeoContent)

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('tools.qrcode.content.geo_latitude')}>
          <Input
            value={geoContent.latitude}
            onChange={(e) => setGeoContent({ latitude: e.target.value })}
            placeholder="30.5728"
            inputMode="decimal"
          />
        </Field>
        <Field label={t('tools.qrcode.content.geo_longitude')}>
          <Input
            value={geoContent.longitude}
            onChange={(e) => setGeoContent({ longitude: e.target.value })}
            placeholder="104.0668"
            inputMode="decimal"
          />
        </Field>
      </div>
      <Field label={t('tools.qrcode.content.geo_label')}>
        <Input
          value={geoContent.label || ''}
          onChange={(e) => setGeoContent({ label: e.target.value })}
          placeholder={t('tools.qrcode.content.geo_label_placeholder')}
          leading={<MapPin size={15} className="text-[var(--text-tertiary)]" />}
        />
      </Field>
    </div>
  )
}