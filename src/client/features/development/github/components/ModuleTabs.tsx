import { Code2, Store } from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { Segmented } from '../../../../components/form'
import { GithubIcon } from './GithubIcon'

export type GithubTab = 'repos' | 'gists' | 'store'

export function ModuleTabs({ value, onChange, updateCount = 0 }: { value: GithubTab; onChange: (value: GithubTab) => void; updateCount?: number }) {
  return (
    <Segmented
      value={value}
      onChange={onChange}
      className="w-full"
      label={t('development.github.module_name')}
      options={[
        {
          value: 'repos',
          label: (
            <span className="inline-flex items-center gap-1.5">
              <GithubIcon className="size-3.5" />
              {t('development.github.tabs.repos')}
            </span>
          ),
        },
        {
          value: 'gists',
          label: (
            <span className="inline-flex items-center gap-1.5">
              <Code2 size={14} />
              {t('development.github.tabs.gists')}
            </span>
          ),
        },
        {
          value: 'store',
          label: (
            <span className="inline-flex items-center gap-1.5">
              <Store size={14} />
              {t('development.github.tabs.store')}
              {updateCount > 0 && (
                <span
                  className="inline-flex min-w-4 items-center justify-center rounded-full bg-[var(--warning)] px-1 text-[length:var(--text-10)] font-semibold leading-4 text-[var(--warning-contrast)]"
                  title={t('development.github.tabs.updates_badge', { count: updateCount })}
                  aria-label={t('development.github.tabs.updates_badge', { count: updateCount })}
                >{updateCount > 99 ? '99+' : updateCount}</span>
              )}
            </span>
          ),
        },
      ]}
    />
  )
}
