import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { ResponseResult } from '@shared/development/api-tester/types'
import { Input } from '../../../../components/form'
import { JsonTree } from '../../../../components/json-tree'
import { Button, IconButton } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { readJsonPath } from '../lib/json-path'
import { ResponseBody, type BodyMode, type ResponseBodyShape } from './ResponseBody'

const BODY_MODE_KEY = {
  pretty: 'development.apitester.pretty',
  raw: 'development.apitester.raw',
  preview: 'development.apitester.preview',
} as const

type JsonQuery =
  | { expression: string; syntax: true }
  | { expression: string; syntax: false; found: boolean; value: unknown }

function readQuery(root: unknown, expression: string): JsonQuery | null {
  if (!expression) return null
  try {
    const result = readJsonPath(root, expression)
    return { expression, syntax: false, found: result.found, value: result.value }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return { expression, syntax: true }
  }
}

/** The body tab: view switch, content type, an optional JSON path, and the body itself. */
export function ResponseBodyView({
  result,
  mode,
  shape,
  onModeChange,
}: {
  result: ResponseResult
  mode: BodyMode
  shape: ResponseBodyShape
  onModeChange: (mode: BodyMode) => void
}) {
  const [filter, setFilter] = useState('')
  // A path belongs to the response it was written against; the next response starts from the body.
  useEffect(() => {
    setFilter('')
  }, [result])
  // The filter only applies to the pretty JSON view; leaving it must drop the query and its stale
  // syntax/no-match message instead of letting them show again the next time Pretty is picked.
  useEffect(() => {
    if (mode !== 'pretty' || !shape.isJson) setFilter('')
  }, [mode, shape.isJson])

  const query = useMemo(
    () => (mode === 'pretty' && shape.isJson ? readQuery(shape.json, filter.trim()) : null),
    [filter, mode, shape.isJson, shape.json],
  )

  let content: ReactNode
  if (query?.syntax) {
    content = (
      <p role="alert" className="p-3 text-[length:var(--text-11)] text-[var(--danger)]">
        {t('development.apitester.json_filter_invalid')}
      </p>
    )
  } else if (query && !query.found) {
    content = (
      <p role="status" className="p-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        {t('development.apitester.json_filter_no_match')}
      </p>
    )
  } else if (query) {
    content = <JsonTree data={query.value} defaultExpandedDepth={2} className="h-full" />
  } else {
    content = <ResponseBody result={result} mode={mode} shape={shape} />
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] px-2 py-1">
        <div
          role="group"
          aria-label={t('development.apitester.body')}
          className="flex items-center gap-0.5"
        >
          {(Object.keys(BODY_MODE_KEY) as BodyMode[]).map((option) => (
            <Button
              key={option}
              size="sm"
              variant={mode === option ? 'secondary' : 'ghost'}
              aria-pressed={mode === option}
              className="px-2 text-[length:var(--text-11)]"
              onClick={() => onModeChange(option)}
            >
              {t(BODY_MODE_KEY[option])}
            </Button>
          ))}
        </div>
        <div className="flex-1" />
        <span className="mr-1 hidden min-w-0 max-w-[45%] truncate text-[length:var(--text-10)] text-[var(--text-quaternary)] sm:inline">
          {result.contentType}
        </span>
      </div>
      {mode === 'pretty' && shape.isJson && (
        <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2 py-1">
          {/* The clear button sits beside the field rather than in its `trailing` slot: that slot
              changes the field's element tree, so the first keystroke would remount the input and
              drop the caret. */}
          <Input
            value={filter}
            aria-label={t('development.apitester.json_filter')}
            placeholder={t('development.apitester.json_filter_placeholder')}
            density="sm"
            className="min-w-0 flex-1 font-mono text-[length:var(--text-11)]"
            onChange={(event) => setFilter(event.target.value)}
          />
          {filter && (
            <IconButton size="xs" label={t('development.apitester.clear')} onClick={() => setFilter('')}>
              <X size={11} />
            </IconButton>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  )
}
