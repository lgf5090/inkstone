/** The quiet search box the favourites and history shelves share. */
import type { ReactElement } from 'react'
import { Search } from 'lucide-react'
import { Input } from '../../../components/form'
import { isImeComposing } from '../../../lib/ime'
import { musicText } from './labels'

export function MusicSearchField({
  value,
  onChange,
  label,
  placeholder,
  className = 'w-full sm:max-w-[280px]',
}: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder: string
  className?: string
}): ReactElement {
  return (
    <Input
      value={value}
      aria-label={label}
      placeholder={placeholder}
      wrapperClassName={className}
      leading={<Search size={14} aria-hidden="true" />}
      onClear={() => onChange('')}
      clearLabel={musicText('music.local.clear_filter')}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !value || isImeComposing(event)) return
        event.preventDefault()
        event.stopPropagation()
        onChange('')
      }}
    />
  )
}
