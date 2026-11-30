import type { CSSProperties, ReactElement } from 'react'
import { normalizeImgbedTagColor } from '@shared/imgbed/model'
import { cn } from '../../../lib/cn'

const TAG_TONES = [
  'border-[color-mix(in_oklab,var(--chart-1)_28%,transparent)] bg-[color-mix(in_oklab,var(--chart-1)_12%,transparent)] text-[var(--chart-1)]',
  'border-[color-mix(in_oklab,var(--chart-2)_28%,transparent)] bg-[color-mix(in_oklab,var(--chart-2)_12%,transparent)] text-[var(--chart-2)]',
  'border-[color-mix(in_oklab,var(--chart-3)_28%,transparent)] bg-[color-mix(in_oklab,var(--chart-3)_12%,transparent)] text-[var(--chart-3)]',
  'border-[color-mix(in_oklab,var(--chart-4)_28%,transparent)] bg-[color-mix(in_oklab,var(--chart-4)_12%,transparent)] text-[var(--chart-4)]',
  'border-[color-mix(in_oklab,var(--chart-5)_28%,transparent)] bg-[color-mix(in_oklab,var(--chart-5)_12%,transparent)] text-[var(--chart-5)]',
] as const

export function tagTone(tag: string): string {
  let hash = 0
  for (let index = 0; index < tag.length; index += 1) hash = (hash * 31 + tag.charCodeAt(index)) >>> 0
  return TAG_TONES[hash % TAG_TONES.length]!
}

export function TagCapsule({ tag, color, onClick, selected = false, className }: { tag: string; color?: string | null; onClick?: () => void; selected?: boolean; className?: string }): ReactElement {
  const customColor = normalizeImgbedTagColor(color)
  const classes = cn(
    'inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[length:var(--text-10-5)] font-medium leading-4',
    customColor
      ? 'border-[color-mix(in_oklab,var(--tag-color)_45%,transparent)] bg-[color-mix(in_oklab,var(--tag-color)_14%,transparent)] text-[var(--text-primary)]'
      : tagTone(tag),
    selected && 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]',
    onClick && 'cursor-pointer transition-opacity hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
    className,
  )
  const content = <span className="truncate">#{tag}</span>
  const style = customColor ? { '--tag-color': customColor } as CSSProperties : undefined
  return onClick
    ? <button type="button" onClick={onClick} title={tag} aria-label={tag} aria-pressed={selected} className={classes} style={style}>{content}</button>
    : <span title={tag} className={classes} style={style}>{content}</span>
}
