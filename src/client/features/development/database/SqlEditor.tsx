import { lazy, Suspense } from 'react'
import { Spinner } from '../../../components/primitives'

const Impl = lazy(() => import('./SqlEditorImpl'))

export interface SqlEditorProps {
  value: string
  onChange: (value: string) => void
  schema: Record<string, string[]>
  onExecute: (sql: string) => void
  onFormat?: (sql: string) => void
  onCursorChange?: (line: number, column: number) => void
  /** Inserts text at the caret whenever `nonce` changes; used by the snippet library. */
  insertRequest?: { text: string; nonce: number }
  placeholder?: string
  readOnly?: boolean
  ariaLabel?: string
  className?: string
}

export function SqlEditor(props: SqlEditorProps) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          <Spinner size={14} />
        </div>
      }
    >
      <Impl {...props} />
    </Suspense>
  )
}
