import { Suspense, lazy, useEffect } from 'react'
import { ChevronLeft, PanelLeft, Wrench } from 'lucide-react'
import { LoadingBlock } from '../../components/feedback'
import { t } from '../../lib/i18n'
import { navigateToPath, usePathname } from '../../lib/app-history'
import { useBreakpoint } from '../../lib/hooks'
import { Drawer } from '../../components/overlay'
import { IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { Resizer } from "@/features/shell/Resizer"
import { ToolsSidebar } from './ToolsSidebar'
import { TOOLS_NAV_WIDTH, toolsSubmoduleFromPath, useToolsStore } from './store'

const PasswordApp = lazy(() => import('./password/PasswordApp').then((m) => ({ default: m.PasswordApp })))
const QrCodeApp = lazy(() => import('./qrcode/QrCodeApp').then((m) => ({ default: m.QrCodeApp })))
const IdPhotoApp = lazy(() => import('./id-photo/IdPhotoApp').then((m) => ({ default: m.IdPhotoApp })))
const ColorApp = lazy(() => import('./color/ColorApp').then((m) => ({ default: m.ColorApp })))
const ShortlinksApp = lazy(() => import('./shortlinks/ShortlinksApp').then((m) => ({ default: m.ShortlinksApp })))
const CalculatorApp = lazy(() => import('./calculator/CalculatorApp').then((m) => ({ default: m.CalculatorApp })))
const CompareApp = lazy(() => import('./compare/CompareApp').then((m) => ({ default: m.CompareApp })))
const NetworkPanelApp = lazy(() => import('./network-panel/NetworkPanelApp').then((m) => ({ default: m.NetworkPanelApp })))
const PromptOptimizerApp = lazy(() => import('./prompt-optimizer/PromptOptimizerApp').then((m) => ({ default: m.PromptOptimizerApp })))
const AddressApp = lazy(() => import('./address/AddressApp').then((m) => ({ default: m.AddressApp })))

export function ToolsApp() {
  const breakpoint = useBreakpoint()
  const isMobile = breakpoint === 'mobile'
  const isTablet = breakpoint === 'tablet'
  const isSmallScreen = isMobile || isTablet

  const toolsNavWidth = useToolsStore((s) => s.toolsNavWidth)
  const toolsNavCollapsed = useToolsStore((s) => s.toolsNavCollapsed)
  const toolsNavDrawerOpen = useToolsStore((s) => s.toolsNavDrawerOpen)
  const setToolsNavWidth = useToolsStore((s) => s.setToolsNavWidth)
  const toggleToolsNav = useToolsStore((s) => s.toggleToolsNav)
  const toggleToolsNavDrawer = useToolsStore((s) => s.toggleToolsNavDrawer)
  const activeSubmodule = useToolsStore((s) => s.activeSubmodule)
  const pathname = usePathname()

  useEffect(() => {
    const fromPath = toolsSubmoduleFromPath(pathname)
    if (fromPath && fromPath !== useToolsStore.getState().activeSubmodule) {
      useToolsStore.getState().setActiveSubmodule(fromPath)
    }
  }, [pathname])

  return (
    <div
      data-testid="tools-app-root"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {isSmallScreen && (
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3">
          {isMobile && (
            <IconButton label={t('tools.back_to_notes')} size="sm" onClick={() => navigateToPath('/')}>
              <ChevronLeft size={16} />
            </IconButton>
          )}
          <Tooltip label={t('tools.sidebar.title')}>
            <IconButton
              label={t('tools.sidebar.title')}
              size="sm"
              onClick={() => toggleToolsNavDrawer(true)}
            >
              <PanelLeft size={16} />
            </IconButton>
          </Tooltip>
          <div className="flex min-w-0 items-center gap-1.5 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            <Wrench size={16} className="shrink-0 text-[var(--text-secondary)]" />
            <span className="truncate">{t('tools.sidebar.title')}</span>
            <span className="text-[var(--text-tertiary)] font-normal">/</span>
            <span className="truncate text-[length:var(--text-13)] font-normal text-[var(--text-secondary)]">
              {activeSubmodule === 'password'
                ? t('tools.password.module_name')
                : activeSubmodule === 'qrcode'
                  ? t('tools.qrcode.module_name')
                  : activeSubmodule === 'id_photo'
                    ? t('tools.id_photo.module_name')
                    : activeSubmodule === 'color'
                      ? t('tools.color.module_name')
                      : activeSubmodule === 'calculator'
                        ? t('tools.calculator.module_name')
                        : activeSubmodule === 'compare'
                          ? t('tools.compare.module_name')
                          : activeSubmodule === 'network_panel'
                            ? t('tools.network_panel.module_name')
                            : activeSubmodule === 'prompt_optimizer'
                              ? t('tools.prompt_optimizer.module_name')
                              : activeSubmodule === 'address'
                                ? t('tools.address.module_name')
                                : t('tools.shortlinks.module_name')}
            </span>
          </div>
        </header>
      )}

      <div className="relative flex min-h-0 min-w-0 flex-1">
        {!isSmallScreen && (
          <>
            <div
              style={{ width: toolsNavCollapsed ? 48 : toolsNavWidth }}
              className="shrink-0 overflow-hidden transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]"
            >
              <ToolsSidebar
                collapsed={toolsNavCollapsed}
                onCollapse={toggleToolsNav}
                onExpand={toggleToolsNav}
              />
            </div>
            {!toolsNavCollapsed && (
              <Resizer
                label={t('tools.sidebar.resize')}
                value={toolsNavWidth}
                min={TOOLS_NAV_WIDTH.min}
                max={TOOLS_NAV_WIDTH.max}
                onChange={setToolsNavWidth}
                onReset={() => setToolsNavWidth(TOOLS_NAV_WIDTH.default)}
              />
            )}
          </>
        )}

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]">
          <Suspense fallback={<LoadingBlock />}>
            {activeSubmodule === 'password' && <PasswordApp />}
            {activeSubmodule === 'qrcode' && <QrCodeApp />}
            {activeSubmodule === 'id_photo' && <IdPhotoApp />}
            {activeSubmodule === 'color' && <ColorApp />}
            {activeSubmodule === 'shortlinks' && <ShortlinksApp />}
            {activeSubmodule === 'calculator' && <CalculatorApp />}
            {activeSubmodule === 'compare' && <CompareApp />}
            {activeSubmodule === 'network_panel' && <NetworkPanelApp />}
            {activeSubmodule === 'prompt_optimizer' && <PromptOptimizerApp />}
            {activeSubmodule === 'address' && <AddressApp />}
          </Suspense>
        </main>
      </div>

      <Drawer
        open={isSmallScreen && toolsNavDrawerOpen}
        onClose={() => toggleToolsNavDrawer(false)}
        side="left"
        width={toolsNavWidth}
        title={t('tools.sidebar.title')}
      >
        <ToolsSidebar
          onCollapse={() => toggleToolsNavDrawer(false)}
          onNavigate={() => toggleToolsNavDrawer(false)}
        />
      </Drawer>
    </div>
  )
}
