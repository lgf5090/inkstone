import { LoadingBlock, Empty } from '../../components/feedback'
import { Button } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { NavAppProvider, NavFilterProvider } from './NavAppContext'
import { NavAppView } from './NavAppView'
import { useNavAppController } from './useNavAppController'

export function NavApp() {
  if (IS_DEMO_MODE) {
    return <div className="flex h-full items-center justify-center p-8 text-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">{t('nav.demo_unavailable')}</div>
  }
  return <NavAppContent />
}

function NavAppContent() {
  const controller = useNavAppController()
  const { status, links, categories, load, error } = controller
  if (status === 'loading' && !links.length && !categories.length) return <LoadingBlock label={t('nav.loading')} />
  if (status === 'error' && !links.length && !categories.length) {
    return <Empty art="folder" title={t('nav.error.generic')} description={error ?? undefined} action={<Button onClick={() => void load(true)}>{t('nav.retry')}</Button>} />
  }
  return (
    <NavAppProvider value={controller}>
      <NavFilterProvider>
        <NavAppView />
      </NavFilterProvider>
    </NavAppProvider>
  )
}
