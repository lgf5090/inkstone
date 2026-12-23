import { cn } from '../../../../lib/cn'
import { t, type MessageKey } from '../../../../lib/i18n'
import { tagColorValue } from '../lib/tag-colors'

const COLOR_LABEL_KEYS: Record<string, MessageKey> = {
  blue: 'development.apitester.color_blue',
  emerald: 'development.apitester.color_emerald',
  amber: 'development.apitester.color_amber',
  red: 'development.apitester.color_red',
  purple: 'development.apitester.color_purple',
  cyan: 'development.apitester.color_cyan',
}

export function colorLabel(color: string): string {
  const key = COLOR_LABEL_KEYS[color]
  return key ? t(key) : color
}

/**
 * The one colour picker the module draws.
 *
 * Workspaces and tags pick from different palettes but render the same swatch row; keeping one
 * component means `aria-pressed`, the ring and the data attribute cannot drift between them.
 */
export function ColorSwatches({
  colors,
  value,
  onChange,
  compact,
  className,
}: {
  colors: readonly string[]
  value: string
  onChange: (color: string) => void
  compact?: boolean
  className?: string
}) {
  return (
    <div className={cn('flex max-w-full flex-wrap items-center gap-1', compact && 'max-h-16 w-full overflow-y-auto', className)}>
      {colors.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={colorLabel(color)}
          aria-pressed={value === color}
          title={colorLabel(color)}
          data-color={color}
          onClick={() => onChange(color)}
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-full',
            value === color && 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-base)]',
          )}
        >
          <span className="size-3.5 rounded-full" style={{ backgroundColor: tagColorValue(color) ?? undefined }} />
        </button>
      ))}
    </div>
  )
}
