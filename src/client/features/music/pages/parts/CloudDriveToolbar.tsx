import type { ReactElement } from 'react'
import { Search } from 'lucide-react'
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
          idPrefix="music-cloud-tabs"
          panelId="music-cloud-panel"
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
        onClear={() => onChange('')}
        clearLabel={musicText('music.cloud.clear_search')}
        placeholder={musicText('music.cloud.search_placeholder')}
        aria-label={musicText('music.cloud.search_placeholder')}
        wrapperClassName="w-full sm:max-w-[360px]"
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
