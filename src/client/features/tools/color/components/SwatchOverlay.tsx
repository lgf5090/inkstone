import type { ReactNode } from 'react'
import { cn } from '../../../../lib/cn'

/**
 * The dimmed layer that covers a colour swatch and reveals its action on hover or focus.
 *
 * Four swatch surfaces used to write `bg-black/60` and `text-white` themselves. The colours now come from
 * the shared scrim tokens (`--scrim-strong` / `--on-scrim`) so this overlay follows both themes like every
 * other modal or overlay in the app.
 */
export function SwatchOverlay({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'absolute inset-0 flex items-center justify-center bg-[var(--scrim-strong)] opacity-0 transition-opacity',
        'group-hover:opacity-100 group-focus-within:opacity-100',
        className,
      )}
    >
      {children}
    </div>
  )
}