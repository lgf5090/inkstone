import type { ReactElement } from 'react'
import { LoadingBlock } from '../../../../components/feedback'
import { musicText } from '../../components/labels'
import type { MusicQueryStatus } from '../../query'
import { PageError } from './PageState'

export function CloudDriveQueryState({ active, status, error, hasData, onRetry }: {
  active: boolean
  status: MusicQueryStatus
  error?: string | null
  hasData: boolean
  onRetry: () => void
}): ReactElement | null {
  if (!active) return null
  if (status === 'loading' && !hasData) return <LoadingBlock label={musicText('music.cloud.loading')} />
  if (status === 'error' && !hasData) return <PageError error={error} onRetry={onRetry} />
  return null
}
