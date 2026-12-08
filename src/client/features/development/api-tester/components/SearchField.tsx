import { Search, X } from 'lucide-react'
import { Input } from '../../../../components/form'
import { IconButton } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'

/** The sidebar's compact search field, with its own clear button. */
export function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <Input
      type="search"
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      leading={<Search size={12} aria-hidden="true" />}
      trailing={
        value ? (
          <IconButton size="xs" label={t('development.apitester.clear')} onClick={() => onChange('')}>
            <X size={11} />
          </IconButton>
        ) : undefined
      }
      onChange={(event) => onChange(event.target.value)}
      density="sm"
      className="text-[length:var(--text-11-5)]"
    />
  )
}
