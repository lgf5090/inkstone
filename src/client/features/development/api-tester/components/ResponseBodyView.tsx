import type { ResponseResult } from '@shared/development/api-tester/types'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { ResponseBody, type BodyMode, type ResponseBodyShape } from './ResponseBody'

const BODY_MODE_KEY = {
  pretty: 'development.apitester.pretty',
  raw: 'development.apitester.raw',
  preview: 'development.apitester.preview',
} as const

/** The body tab: view switch, content type and the rendered body itself. */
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
      <div className="min-h-0 flex-1">
        <ResponseBody result={result} mode={mode} shape={shape} />
      </div>
    </div>
  )
}
