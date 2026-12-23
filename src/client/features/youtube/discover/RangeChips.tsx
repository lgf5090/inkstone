import { TIME_RANGES, type TimeRange } from '@shared/youtube/model'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { RANGE_LABELS } from '../prefs'

export function RangeChips({ value, onChange }: { value: TimeRange; onChange: (range: TimeRange) => void }) {
  return (
    <div role="group" aria-label={t('youtube.range.filter')} className="-mx-px flex gap-1 overflow-x-auto px-3 py-1.5 [scrollbar-width:none]">
      {TIME_RANGES.map((range) => {
        const active = range === value
        return (
          <Button
            key={range}
            size="sm"
            variant={active ? 'primary' : 'secondary'}
            aria-pressed={active}
            onClick={() => onChange(range)}
            className="h-7 shrink-0 rounded-[var(--r-full)] px-[var(--sp-2-5)] text-[length:var(--text-11)] shadow-none md:h-7"
          >
            {t(RANGE_LABELS[range])}
          </Button>
        )
      })}
    </div>
  )
}
