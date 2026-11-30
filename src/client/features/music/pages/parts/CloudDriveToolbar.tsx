import type { ReactElement } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { navigateToAddress } from '../../../../lib/app-history'
import { SectionHeader } from '../../components/SectionHeader'
import { MusicTabs } from '../../components/Tabs'
import { musicText } from '../../components/labels'

export type CloudSource = 'r2' | 'webdav' | 'alist'

export function CloudDriveHeader({ source, onChange }: {
  source: CloudSource
  onChange: (source: CloudSource) => void
}): ReactElement {
  return (
    <>
      <SectionHeader
        className="shrink-0"
        level={1}
        title={musicText('music.page.cloud')}
        description={musicText('music.cloud.description')}
        action={{
          label: musicText('music.cloud.manage_uploads'),
          onClick: () => navigateToAddress('/music/uploads'),
        }}
      />
      <div className="shrink-0">
        <MusicTabs<CloudSource>
          value={source}
          label={musicText('music.cloud.sources')}
          onChange={onChange}
          items={[
            { value: 'r2', label: musicText('music.cloud.source.r2') },
            { value: 'webdav', label: musicText('music.cloud.source.webdav') },
            { value: 'alist', label: musicText('music.cloud.source.alist') },
          ]}
        />
      </div>
    </>
  )
}

export function CloudDriveSearch({ filter, searchCount, onChange }: {
  filter: string
  searchCount: number
  onChange: (value: string) => void
}): ReactElement {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Input
        value={filter}
        leading={<Search size={14} aria-hidden="true" />}
        trailing={filter ? (
          <button
            type="button"
            aria-label={musicText('music.cloud.clear_search')}
            className="grid h-5 w-5 place-items-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onClick={() => onChange('')}
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : undefined}
        placeholder={musicText('music.cloud.search_placeholder')}
        aria-label={musicText('music.cloud.search_placeholder')}
        className="w-full sm:max-w-[360px]"
        onChange={(event) => onChange(event.target.value)}
      />
      {filter.trim() && (
        <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
          {musicText('music.cloud.search_matches', { count: searchCount })}
        </span>
      )}
    </div>
  )
}

export function UploadProgress({ label, target, onCancel }: {
  label: string
  target: string
  onCancel: () => void
}): ReactElement {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2">
      <p role="status" className="min-w-0 flex-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
        {label} · {target}
      </p>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        {musicText('music.upload.cancel')}
      </Button>
    </div>
  )
}
