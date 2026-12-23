import type { ComponentType } from 'react'
import { Award, BarChart3, Binary, Blend, BookOpen, Bot, Camera, Calculator, CalendarDays, CheckSquare, ClipboardCheck, Coins, Columns2, Compass, Database, Diff, FileText, Film, FolderArchive, FolderOpen, FolderTree, Gauge, Globe, Heart, History, Image, KeyRound, Keyboard, Layers, LayoutDashboard, LayoutGrid, LayoutTemplate, LineChart, Link2, MapPin, PanelLeft, Palette, Printer, QrCode, Ruler, Sigma, ScanLine, Settings, ShieldCheck, Sparkles, Star, TextCursorInput, Users } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../lib/i18n'
import { navigateToAddress, navigateToPath } from '../../lib/app-history'
import { IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { useToolsStore, toolsPathForSubmodule, type CalculatorNavView, type PromptOptimizerNavView, type AddressNavView, type ColorNavView, type CompareNavView, type IdPhotoNavView, type NetworkPanelNavView, type PasswordNavView, type QrCodeNavView, type ShortlinksNavView, type ToolsSubmodule } from './store'
import { usePasswordVaultStore } from './password/store'
import { useShortlinksStore } from './shortlinks/store'
import { ToolsSidebarView } from './ToolsSidebarView'

export interface NavSlot {
  id: PasswordNavView
  labelKey: MessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

export interface QrNavSlot {
  id: QrCodeNavView
  labelKey: MessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

export interface IdPhotoNavSlot {
  id: IdPhotoNavView
  labelKey: MessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

export interface ColorNavSlot {
  id: ColorNavView
  labelKey: MessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

const ID_PHOTO_NAV_SLOTS: readonly IdPhotoNavSlot[] = [
  { id: 'studio', labelKey: 'tools.id_photo.nav.studio', icon: Camera },
  { id: 'compliance', labelKey: 'tools.id_photo.nav.compliance', icon: ShieldCheck },
  { id: 'compare', labelKey: 'tools.id_photo.nav.compare', icon: Columns2 },
  { id: 'print', labelKey: 'tools.id_photo.nav.print', icon: Printer },
  { id: 'batch', labelKey: 'tools.id_photo.nav.batch', icon: Layers },
  { id: 'specs', labelKey: 'tools.id_photo.nav.specs', icon: Award },
  { id: 'history', labelKey: 'tools.id_photo.nav.history', icon: History },
  { id: 'settings', labelKey: 'tools.id_photo.nav.settings', icon: Settings },
]

const CALCULATOR_NAV_SLOTS: readonly { id: CalculatorNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string }> }[] = [
  { id: 'standard', labelKey: 'tools.calculator.nav.standard', icon: Calculator },
  { id: 'scientific', labelKey: 'tools.calculator.nav.scientific', icon: Sigma },
  { id: 'programmer', labelKey: 'tools.calculator.nav.programmer', icon: Binary },
  { id: 'date', labelKey: 'tools.calculator.nav.date', icon: CalendarDays },
  { id: 'unit', labelKey: 'tools.calculator.nav.unit', icon: Ruler },
  { id: 'currency', labelKey: 'tools.calculator.nav.currency', icon: Coins },
  { id: 'graph', labelKey: 'tools.calculator.nav.graph', icon: LineChart },
  { id: 'kinship', labelKey: 'tools.calculator.nav.kinship', icon: Users },
  { id: 'textcalc', labelKey: 'tools.calculator.nav.textcalc', icon: TextCursorInput },
  { id: 'settings', labelKey: 'tools.calculator.nav.settings', icon: Settings },
]

const COMPARE_NAV_SLOTS: readonly { id: CompareNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string }> }[] = [
  { id: 'text', labelKey: 'tools.compare.nav.text', icon: FileText },
  { id: 'files', labelKey: 'tools.compare.nav.files', icon: FolderOpen },
  { id: 'folders', labelKey: 'tools.compare.nav.folders', icon: FolderTree },
  { id: 'images', labelKey: 'tools.compare.nav.images', icon: Image },
  { id: 'projects', labelKey: 'tools.compare.nav.projects', icon: FolderArchive },
  { id: 'stats', labelKey: 'tools.compare.nav.stats', icon: LineChart },
  { id: 'shortcuts', labelKey: 'tools.compare.nav.shortcuts', icon: Keyboard },
]

const PROMPT_OPTIMIZER_NAV_SLOTS: readonly { id: PromptOptimizerNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string }> }[] = [
  { id: 'basic_system', labelKey: 'tools.prompt_optimizer.nav.basic_system', icon: Sparkles },
  { id: 'basic_user', labelKey: 'tools.prompt_optimizer.nav.basic_user', icon: TextCursorInput },
  { id: 'pro_multi', labelKey: 'tools.prompt_optimizer.nav.pro_multi', icon: Bot },
  { id: 'pro_variable', labelKey: 'tools.prompt_optimizer.nav.pro_variable', icon: Binary },
  { id: 'image_text2image', labelKey: 'tools.prompt_optimizer.nav.image_text2image', icon: Image },
  { id: 'image_image2image', labelKey: 'tools.prompt_optimizer.nav.image_image2image', icon: Blend },
  { id: 'image_multiimage', labelKey: 'tools.prompt_optimizer.nav.image_multiimage', icon: Layers },
  { id: 'video_text2video', labelKey: 'tools.prompt_optimizer.nav.video_text2video', icon: Film },
  { id: 'video_image2video', labelKey: 'tools.prompt_optimizer.nav.video_image2video', icon: Film },
  { id: 'arena', labelKey: 'tools.prompt_optimizer.nav.arena', icon: LineChart },
  { id: 'favorites', labelKey: 'tools.prompt_optimizer.nav.favorites', icon: Star },
  { id: 'templates', labelKey: 'tools.prompt_optimizer.nav.templates', icon: LayoutTemplate },
  { id: 'history', labelKey: 'tools.prompt_optimizer.nav.history', icon: History },
  { id: 'datasets', labelKey: 'tools.prompt_optimizer.nav.datasets', icon: Database },
  { id: 'evaluations', labelKey: 'tools.prompt_optimizer.nav.evaluations', icon: ClipboardCheck },
  { id: 'usage', labelKey: 'tools.prompt_optimizer.nav.usage', icon: BarChart3 },
  { id: 'settings', labelKey: 'tools.prompt_optimizer.nav.settings', icon: Settings },
]

const ADDRESS_NAV_SLOTS: readonly { id: AddressNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string }> }[] = [
  { id: 'generator', labelKey: 'tools.address.nav.generator', icon: Globe },
  { id: 'favorites', labelKey: 'tools.address.nav.favorites', icon: Star },
  { id: 'history', labelKey: 'tools.address.nav.history', icon: History },
  { id: 'batch', labelKey: 'tools.address.nav.batch', icon: Layers },
  { id: 'settings', labelKey: 'tools.address.nav.settings', icon: Settings },
]

const NETWORK_PANEL_NAV_SLOTS: readonly { id: NetworkPanelNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string }> }[] = [
  { id: 'speed', labelKey: 'tools.network_panel.nav.speed', icon: Gauge },
  { id: 'info', labelKey: 'tools.network_panel.nav.info', icon: Globe },
  { id: 'history', labelKey: 'tools.network_panel.nav.history', icon: History },
  { id: 'settings', labelKey: 'tools.network_panel.nav.settings', icon: Settings },
]

const COLOR_NAV_SLOTS: readonly ColorNavSlot[] = [
  { id: 'studio', labelKey: 'tools.color.nav.studio', icon: Palette },
  { id: 'algorithm', labelKey: 'tools.color.nav.algorithm', icon: Binary },
  { id: 'ai_palette', labelKey: 'tools.color.nav.ai_palette', icon: Bot },
  { id: 'ui_palettes', labelKey: 'tools.color.nav.ui_palettes', icon: LayoutGrid },
  { id: 'image_palette', labelKey: 'tools.color.nav.image_palette', icon: Image },
  { id: 'traditional', labelKey: 'tools.color.nav.traditional', icon: BookOpen },
  { id: 'gradient', labelKey: 'tools.color.nav.gradient', icon: Blend },
  { id: 'color_hunt', labelKey: 'tools.color.nav.color_hunt', icon: Heart },
  { id: 'favorites', labelKey: 'tools.color.nav.favorites', icon: Star },
  { id: 'settings', labelKey: 'tools.color.nav.settings', icon: Settings },
]

const QRCODE_NAV_SLOTS: readonly QrNavSlot[] = [
  { id: 'generator', labelKey: 'tools.qrcode.nav.generator', icon: QrCode },
  { id: 'scanner', labelKey: 'tools.qrcode.nav.scanner', icon: ScanLine },
  { id: 'compare', labelKey: 'tools.qrcode.nav.compare', icon: Compass },
  { id: 'batch', labelKey: 'tools.qrcode.nav.batch', icon: Layers },
  { id: 'history', labelKey: 'tools.qrcode.nav.history', icon: History },
  { id: 'templates', labelKey: 'tools.qrcode.nav.templates', icon: LayoutTemplate },
  { id: 'settings', labelKey: 'tools.qrcode.nav.settings', icon: Settings },
]

export interface ShortlinksNavSlot {
  id: ShortlinksNavView
  labelKey: MessageKey
  icon: ComponentType<{ size?: number; className?: string }>
}

const SHORTLINKS_NAV_SLOTS: readonly ShortlinksNavSlot[] = [
  { id: 'dashboard', labelKey: 'tools.shortlinks.nav.dashboard', icon: LayoutDashboard },
  { id: 'links', labelKey: 'tools.shortlinks.nav.links', icon: Link2 },
  { id: 'bundles', labelKey: 'tools.shortlinks.nav.bundles', icon: FolderArchive },
  { id: 'settings', labelKey: 'tools.shortlinks.nav.settings', icon: Settings },
]

const PASSWORD_NAV_SLOTS: readonly NavSlot[] = [
  { id: 'all', labelKey: 'tools.password.nav.all', icon: Layers },
  { id: 'favorites', labelKey: 'tools.password.nav.favorites', icon: Star },
  { id: 'generator', labelKey: 'tools.password.nav.generator', icon: Sparkles },
  { id: 'groups', labelKey: 'tools.password.nav.groups', icon: FolderTree },
  { id: 'backup_settings', labelKey: 'tools.password.nav.backup_settings', icon: Settings },
  { id: 'batch_operations', labelKey: 'tools.password.nav.batch_operations', icon: CheckSquare },
  { id: 'health', labelKey: 'tools.password.nav.health', icon: ShieldCheck },
]

export interface ToolsSidebarProps {
  collapsed?: boolean
  onCollapse?: () => void
  onExpand?: () => void
  onNavigate?: () => void
}

export function ToolsSidebar({
  collapsed = false,
  onCollapse,
  onExpand,
  onNavigate,
}: ToolsSidebarProps) {
  const activeSubmodule = useToolsStore((s) => s.activeSubmodule)
  const setActiveSubmodule = useToolsStore((s) => s.setActiveSubmodule)
  const passwordModuleExpanded = useToolsStore((s) => s.passwordModuleExpanded)
  const togglePasswordModuleExpanded = useToolsStore((s) => s.togglePasswordModuleExpanded)
  const activePasswordView = useToolsStore((s) => s.activePasswordView)
  const setActivePasswordView = useToolsStore((s) => s.setActivePasswordView)
  const qrcodeModuleExpanded = useToolsStore((s) => s.qrcodeModuleExpanded)
  const toggleQrcodeModuleExpanded = useToolsStore((s) => s.toggleQrcodeModuleExpanded)
  const activeQrCodeView = useToolsStore((s) => s.activeQrCodeView)
  const setActiveQrCodeView = useToolsStore((s) => s.setActiveQrCodeView)
  const idPhotoModuleExpanded = useToolsStore((s) => s.idPhotoModuleExpanded)
  const toggleIdPhotoModuleExpanded = useToolsStore((s) => s.toggleIdPhotoModuleExpanded)
  const activeIdPhotoView = useToolsStore((s) => s.activeIdPhotoView)
  const setActiveIdPhotoView = useToolsStore((s) => s.setActiveIdPhotoView)
  const colorModuleExpanded = useToolsStore((s) => s.colorModuleExpanded)
  const toggleColorModuleExpanded = useToolsStore((s) => s.toggleColorModuleExpanded)
  const activeColorView = useToolsStore((s) => s.activeColorView)
  const setActiveColorView = useToolsStore((s) => s.setActiveColorView)
  const calculatorModuleExpanded = useToolsStore((s) => s.calculatorModuleExpanded)
  const toggleCalculatorModuleExpanded = useToolsStore((s) => s.toggleCalculatorModuleExpanded)
  const activeCalculatorView = useToolsStore((s) => s.activeCalculatorView)
  const setActiveCalculatorView = useToolsStore((s) => s.setActiveCalculatorView)
  const compareModuleExpanded = useToolsStore((s) => s.compareModuleExpanded)
  const toggleCompareModuleExpanded = useToolsStore((s) => s.toggleCompareModuleExpanded)
  const activeCompareView = useToolsStore((s) => s.activeCompareView)
  const setActiveCompareView = useToolsStore((s) => s.setActiveCompareView)
  const promptOptimizerModuleExpanded = useToolsStore((s) => s.promptOptimizerModuleExpanded)
  const togglePromptOptimizerModuleExpanded = useToolsStore((s) => s.togglePromptOptimizerModuleExpanded)
  const activePromptOptimizerView = useToolsStore((s) => s.activePromptOptimizerView)
  const setActivePromptOptimizerView = useToolsStore((s) => s.setActivePromptOptimizerView)
  const addressModuleExpanded = useToolsStore((s) => s.addressModuleExpanded)
  const toggleAddressModuleExpanded = useToolsStore((s) => s.toggleAddressModuleExpanded)
  const activeAddressView = useToolsStore((s) => s.activeAddressView)
  const setActiveAddressView = useToolsStore((s) => s.setActiveAddressView)
  const networkPanelModuleExpanded = useToolsStore((s) => s.networkPanelModuleExpanded)
  const toggleNetworkPanelModuleExpanded = useToolsStore((s) => s.toggleNetworkPanelModuleExpanded)
  const activeNetworkPanelView = useToolsStore((s) => s.activeNetworkPanelView)
  const setActiveNetworkPanelView = useToolsStore((s) => s.setActiveNetworkPanelView)
  const shortlinksModuleExpanded = useToolsStore((s) => s.shortlinksModuleExpanded)
  const toggleShortlinksModuleExpanded = useToolsStore((s) => s.toggleShortlinksModuleExpanded)
  const activeShortlinksView = useToolsStore((s) => s.activeShortlinksView)
  const setActiveShortlinksView = useToolsStore((s) => s.setActiveShortlinksView)
  const isUnlocked = usePasswordVaultStore((s) => s.isUnlocked)
  const isBackupSettingsOpen = usePasswordVaultStore((s) => s.isBackupSettingsOpen)
  const isBatchOperationsOpen = usePasswordVaultStore((s) => s.isBatchOperationsOpen)

  // The path is part of the state, not a side effect of it: a new tab, a bookmark or the back button
  // has to land on the module the address names, and the next visit starts from what the URL says.
  const openSubmodule = (submodule: ToolsSubmodule) => {
    setActiveSubmodule(submodule)
    navigateToPath(toolsPathForSubmodule(submodule))
  }

  const handleSlotClick = (slotId: PasswordNavView) => {
    openSubmodule('password')
    if (slotId === 'backup_settings') {
      usePasswordVaultStore.getState().openBackupSettings()
    } else if (slotId === 'batch_operations') {
      usePasswordVaultStore.getState().openBatchOperations()
    } else {
      setActivePasswordView(slotId)
    }
    onNavigate?.()
  }

  const handleQrSlotClick = (slotId: QrCodeNavView) => {
    openSubmodule('qrcode')
    setActiveQrCodeView(slotId)
    onNavigate?.()
  }

  const handleIdPhotoSlotClick = (slotId: IdPhotoNavView) => {
    setActiveSubmodule('id_photo')
    setActiveIdPhotoView(slotId)
    navigateToAddress(toolsPathForSubmodule('id_photo'), `view=${slotId}`)
    onNavigate?.()
  }

  const handleColorSlotClick = (slotId: ColorNavView) => {
    openSubmodule('color')
    setActiveColorView(slotId)
    onNavigate?.()
  }

  const handleCalculatorSlotClick = (slotId: CalculatorNavView) => {
    setActiveSubmodule('calculator')
    setActiveCalculatorView(slotId)
    navigateToAddress(toolsPathForSubmodule('calculator'), `view=${slotId}`)
    onNavigate?.()
  }

  const handleCompareSlotClick = (slotId: CompareNavView) => {
    openSubmodule('compare')
    setActiveCompareView(slotId)
    onNavigate?.()
  }

  const handlePromptOptimizerSlotClick = (slotId: PromptOptimizerNavView) => {
    setActiveSubmodule('prompt_optimizer')
    setActivePromptOptimizerView(slotId)
    navigateToAddress(toolsPathForSubmodule('prompt_optimizer'), `view=${slotId}`)
    onNavigate?.()
  }

  const handleNetworkPanelSlotClick = (slotId: NetworkPanelNavView) => {
    openSubmodule('network_panel')
    setActiveNetworkPanelView(slotId)
    navigateToAddress(toolsPathForSubmodule('network_panel'), `view=${slotId}`)
    onNavigate?.()
  }

  const handleAddressSlotClick = (slotId: AddressNavView) => {
    setActiveSubmodule('address')
    setActiveAddressView(slotId)
    navigateToAddress(toolsPathForSubmodule('address'), `view=${slotId}`)
    onNavigate?.()
  }

  const handleShortlinksSlotClick = (slotId: ShortlinksNavView) => {
    openSubmodule('shortlinks')
    setActiveShortlinksView(slotId)
    useShortlinksStore.getState().selectLink(null)
    onNavigate?.()
  }

  if (collapsed) {
    return (
      <aside
        aria-label={t('tools.sidebar.title')}
        className="flex h-full min-h-0 w-12 shrink-0 flex-col items-center border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]"
      >
        <div className="flex h-11 w-full shrink-0 items-center justify-center border-b border-[var(--border-subtle)]">
          <Tooltip label={t('tools.sidebar.expand')} side="right">
            <IconButton
              label={t('tools.sidebar.expand')}
              size="sm"
              onClick={onExpand}
            >
              <PanelLeft size={16} />
            </IconButton>
          </Tooltip>
        </div>

        <div className="flex w-full flex-col items-center gap-1 py-2">
          <Tooltip label={t('tools.shortlinks.module_name')} side="right">
            <IconButton
              label={t('tools.shortlinks.module_name')}
              size="sm"
              active={activeSubmodule === 'shortlinks'}
              onClick={() => {
                openSubmodule('shortlinks')
                onExpand?.()
              }}
            >
              <Link2 size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.password.module_name')} side="right">
            <IconButton
              label={t('tools.password.module_name')}
              size="sm"
              active={activeSubmodule === 'password'}
              onClick={() => {
                openSubmodule('password')
                onExpand?.()
              }}
            >
              <KeyRound size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.qrcode.module_name')} side="right">
            <IconButton
              label={t('tools.qrcode.module_name')}
              size="sm"
              active={activeSubmodule === 'qrcode'}
              onClick={() => {
                openSubmodule('qrcode')
                onExpand?.()
              }}
            >
              <QrCode size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.id_photo.module_name')} side="right">
            <IconButton
              label={t('tools.id_photo.module_name')}
              size="sm"
              active={activeSubmodule === 'id_photo'}
              onClick={() => {
                openSubmodule('id_photo')
                onExpand?.()
              }}
            >
              <Camera size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.color.module_name')} side="right">
            <IconButton
              label={t('tools.color.module_name')}
              size="sm"
              active={activeSubmodule === 'color'}
              onClick={() => {
                openSubmodule('color')
                onExpand?.()
              }}
            >
              <Palette size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.calculator.module_name')} side="right">
            <IconButton
              label={t('tools.calculator.module_name')}
              size="sm"
              active={activeSubmodule === 'calculator'}
              onClick={() => {
                openSubmodule('calculator')
                onExpand?.()
              }}
            >
              <Calculator size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.compare.module_name')} side="right">
            <IconButton
              label={t('tools.compare.module_name')}
              size="sm"
              active={activeSubmodule === 'compare'}
              onClick={() => {
                openSubmodule('compare')
                onExpand?.()
              }}
            >
              <Diff size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.network_panel.module_name')} side="right">
            <IconButton
              label={t('tools.network_panel.module_name')}
              size="sm"
              active={activeSubmodule === 'network_panel'}
              onClick={() => {
                openSubmodule('network_panel')
                onExpand?.()
              }}
            >
              <Gauge size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.prompt_optimizer.module_name')} side="right">
            <IconButton
              label={t('tools.prompt_optimizer.module_name')}
              size="sm"
              active={activeSubmodule === 'prompt_optimizer'}
              onClick={() => {
                openSubmodule('prompt_optimizer')
                onExpand?.()
              }}
            >
              <Sparkles size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.address.module_name')} side="right">
            <IconButton
              label={t('tools.address.module_name')}
              size="sm"
              active={activeSubmodule === 'address'}
              onClick={() => {
                openSubmodule('address')
                onExpand?.()
              }}
            >
              <MapPin size={16} />
            </IconButton>
          </Tooltip>
        </div>
      </aside>
    )
  }

  return <ToolsSidebarView onCollapse={onCollapse} shortlinksModuleExpanded={shortlinksModuleExpanded} toggleShortlinksModuleExpanded={toggleShortlinksModuleExpanded} activeSubmodule={activeSubmodule} activeShortlinksView={activeShortlinksView} handleShortlinksSlotClick={handleShortlinksSlotClick} passwordModuleExpanded={passwordModuleExpanded} togglePasswordModuleExpanded={togglePasswordModuleExpanded} isUnlocked={isUnlocked} isBackupSettingsOpen={isBackupSettingsOpen} isBatchOperationsOpen={isBatchOperationsOpen} activePasswordView={activePasswordView} handleSlotClick={handleSlotClick} qrcodeModuleExpanded={qrcodeModuleExpanded} toggleQrcodeModuleExpanded={toggleQrcodeModuleExpanded} activeQrCodeView={activeQrCodeView} handleQrSlotClick={handleQrSlotClick} idPhotoModuleExpanded={idPhotoModuleExpanded} toggleIdPhotoModuleExpanded={toggleIdPhotoModuleExpanded} activeIdPhotoView={activeIdPhotoView} handleIdPhotoSlotClick={handleIdPhotoSlotClick} colorModuleExpanded={colorModuleExpanded} toggleColorModuleExpanded={toggleColorModuleExpanded} activeColorView={activeColorView} handleColorSlotClick={handleColorSlotClick} calculatorModuleExpanded={calculatorModuleExpanded} toggleCalculatorModuleExpanded={toggleCalculatorModuleExpanded} activeCalculatorView={activeCalculatorView} handleCalculatorSlotClick={handleCalculatorSlotClick} compareModuleExpanded={compareModuleExpanded} toggleCompareModuleExpanded={toggleCompareModuleExpanded} activeCompareView={activeCompareView} handleCompareSlotClick={handleCompareSlotClick} networkPanelModuleExpanded={networkPanelModuleExpanded} toggleNetworkPanelModuleExpanded={toggleNetworkPanelModuleExpanded} activeNetworkPanelView={activeNetworkPanelView} handleNetworkPanelSlotClick={handleNetworkPanelSlotClick} promptOptimizerModuleExpanded={promptOptimizerModuleExpanded} togglePromptOptimizerModuleExpanded={togglePromptOptimizerModuleExpanded} activePromptOptimizerView={activePromptOptimizerView} handlePromptOptimizerSlotClick={handlePromptOptimizerSlotClick} addressModuleExpanded={addressModuleExpanded} toggleAddressModuleExpanded={toggleAddressModuleExpanded} activeAddressView={activeAddressView} handleAddressSlotClick={handleAddressSlotClick} SHORTLINKS_NAV_SLOTS={SHORTLINKS_NAV_SLOTS} PASSWORD_NAV_SLOTS={PASSWORD_NAV_SLOTS} QRCODE_NAV_SLOTS={QRCODE_NAV_SLOTS} ID_PHOTO_NAV_SLOTS={ID_PHOTO_NAV_SLOTS} COLOR_NAV_SLOTS={COLOR_NAV_SLOTS} CALCULATOR_NAV_SLOTS={CALCULATOR_NAV_SLOTS} COMPARE_NAV_SLOTS={COMPARE_NAV_SLOTS} NETWORK_PANEL_NAV_SLOTS={NETWORK_PANEL_NAV_SLOTS} PROMPT_OPTIMIZER_NAV_SLOTS={PROMPT_OPTIMIZER_NAV_SLOTS} ADDRESS_NAV_SLOTS={ADDRESS_NAV_SLOTS} />;
}
