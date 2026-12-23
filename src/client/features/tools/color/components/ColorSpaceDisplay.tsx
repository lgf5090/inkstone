import { Check, Copy } from 'lucide-react'
import type { ColorSpaceValues } from '@shared/tools/color/types'
import { t } from '../../../../lib/i18n'
import { useColorStudioStore } from '../store'
import { colorSpaceItems } from '../lib/color-format'
import { useTransientValue } from '../lib/use-transient-value'

export interface ColorSpaceDisplayProps {
  spaces: ColorSpaceValues
}

export function ColorSpaceDisplay({ spaces }: ColorSpaceDisplayProps) {
  const copyColor = useColorStudioStore((s) => s.copyColor)
  const [copiedKey, flashCopied] = useTransientValue<string>(1500)

  const items = colorSpaceItems(spaces)

  const handleCopy = async (item: { key: string; label: string; value: string }) => {
    const copied = await copyColor(item.value, item.label)
    if (copied) flashCopied(item.key)
  }

  return (
    <div className="flex flex-col gap-2 w-full">
      <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
        {t('tools.color.studio.spaces')}
      </h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
        {items.map((item) => {
          const isCopied = copiedKey === item.key
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleCopy(item)}
              aria-label={t('tools.color.space.copy_aria', { label: item.label, value: item.value })}
              className="flex items-center justify-between p-2.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-default)] transition-all text-left group"
            >
              <div className="min-w-0 pr-2">
                <span className="block text-[length:var(--text-11)] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
                  {item.label}
                </span>
                <span className="block text-[length:var(--text-12)] font-mono text-[var(--text-primary)] truncate mt-0.5 font-medium">
                  {item.value}
                </span>
              </div>
              <div className="shrink-0 p-1.5 rounded text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)]">
                {isCopied ? (
                  <Check size={14} className="text-[var(--accent)]" />
                ) : (
                  <Copy size={14} />
                )}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}
