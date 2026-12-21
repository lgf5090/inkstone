/** Presentation view for ToolsSidebar. */
import type { ComponentType } from 'react'
import { Camera, Calculator, ChevronRight, Diff, Gauge, KeyRound, Link2, MapPin, PanelLeftClose, Lock, Palette, QrCode, Sparkles, Wrench } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { type CalculatorNavView, type PromptOptimizerNavView, type AddressNavView, type ColorNavView, type CompareNavView, type IdPhotoNavView, type NetworkPanelNavView, type PasswordNavView, type QrCodeNavView, type ShortlinksNavView, type ToolsSubmodule } from './store'
import { GroupTree } from './password/GroupTree'
import { usePasswordVaultStore } from './password/store'
import type { ShortlinksNavSlot, NavSlot, QrNavSlot, IdPhotoNavSlot, ColorNavSlot } from './ToolsSidebar'

export interface ToolsSidebarViewProps {
  onCollapse: (() => void) | undefined;
  shortlinksModuleExpanded: boolean;
  toggleShortlinksModuleExpanded: () => void;
  activeSubmodule: ToolsSubmodule;
  activeShortlinksView: ShortlinksNavView;
  handleShortlinksSlotClick: (slotId: ShortlinksNavView) => void;
  passwordModuleExpanded: boolean;
  togglePasswordModuleExpanded: () => void;
  isUnlocked: boolean;
  isBackupSettingsOpen: boolean;
  isBatchOperationsOpen: boolean;
  activePasswordView: PasswordNavView;
  handleSlotClick: (slotId: PasswordNavView) => void;
  qrcodeModuleExpanded: boolean;
  toggleQrcodeModuleExpanded: () => void;
  activeQrCodeView: QrCodeNavView;
  handleQrSlotClick: (slotId: QrCodeNavView) => void;
  idPhotoModuleExpanded: boolean;
  toggleIdPhotoModuleExpanded: () => void;
  activeIdPhotoView: IdPhotoNavView;
  handleIdPhotoSlotClick: (slotId: IdPhotoNavView) => void;
  colorModuleExpanded: boolean;
  toggleColorModuleExpanded: () => void;
  activeColorView: ColorNavView;
  handleColorSlotClick: (slotId: ColorNavView) => void;
  calculatorModuleExpanded: boolean;
  toggleCalculatorModuleExpanded: () => void;
  activeCalculatorView: CalculatorNavView;
  handleCalculatorSlotClick: (slotId: CalculatorNavView) => void;
  compareModuleExpanded: boolean;
  toggleCompareModuleExpanded: () => void;
  activeCompareView: CompareNavView;
  handleCompareSlotClick: (slotId: CompareNavView) => void;
  networkPanelModuleExpanded: boolean;
  toggleNetworkPanelModuleExpanded: () => void;
  activeNetworkPanelView: NetworkPanelNavView;
  handleNetworkPanelSlotClick: (slotId: NetworkPanelNavView) => void;
  promptOptimizerModuleExpanded: boolean;
  togglePromptOptimizerModuleExpanded: () => void;
  activePromptOptimizerView: PromptOptimizerNavView;
  handlePromptOptimizerSlotClick: (slotId: PromptOptimizerNavView) => void;
  addressModuleExpanded: boolean;
  toggleAddressModuleExpanded: () => void;
  activeAddressView: AddressNavView;
  handleAddressSlotClick: (slotId: AddressNavView) => void;
  SHORTLINKS_NAV_SLOTS: readonly ShortlinksNavSlot[];
  PASSWORD_NAV_SLOTS: readonly NavSlot[];
  QRCODE_NAV_SLOTS: readonly QrNavSlot[];
  ID_PHOTO_NAV_SLOTS: readonly IdPhotoNavSlot[];
  COLOR_NAV_SLOTS: readonly ColorNavSlot[];
  CALCULATOR_NAV_SLOTS: readonly { id: CalculatorNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string; }>; }[];
  COMPARE_NAV_SLOTS: readonly { id: CompareNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string; }>; }[];
  NETWORK_PANEL_NAV_SLOTS: readonly { id: NetworkPanelNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string; }>; }[];
  PROMPT_OPTIMIZER_NAV_SLOTS: readonly { id: PromptOptimizerNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string; }>; }[];
  ADDRESS_NAV_SLOTS: readonly { id: AddressNavView; labelKey: MessageKey; icon: ComponentType<{ size?: number; className?: string; }>; }[];
}

export function ToolsSidebarView({
  onCollapse,
  shortlinksModuleExpanded,
  toggleShortlinksModuleExpanded,
  activeSubmodule,
  activeShortlinksView,
  handleShortlinksSlotClick,
  passwordModuleExpanded,
  togglePasswordModuleExpanded,
  isUnlocked,
  isBackupSettingsOpen,
  isBatchOperationsOpen,
  activePasswordView,
  handleSlotClick,
  qrcodeModuleExpanded,
  toggleQrcodeModuleExpanded,
  activeQrCodeView,
  handleQrSlotClick,
  idPhotoModuleExpanded,
  toggleIdPhotoModuleExpanded,
  activeIdPhotoView,
  handleIdPhotoSlotClick,
  colorModuleExpanded,
  toggleColorModuleExpanded,
  activeColorView,
  handleColorSlotClick,
  calculatorModuleExpanded,
  toggleCalculatorModuleExpanded,
  activeCalculatorView,
  handleCalculatorSlotClick,
  compareModuleExpanded,
  toggleCompareModuleExpanded,
  activeCompareView,
  handleCompareSlotClick,
  networkPanelModuleExpanded,
  toggleNetworkPanelModuleExpanded,
  activeNetworkPanelView,
  handleNetworkPanelSlotClick,
  promptOptimizerModuleExpanded,
  togglePromptOptimizerModuleExpanded,
  activePromptOptimizerView,
  handlePromptOptimizerSlotClick,
  addressModuleExpanded,
  toggleAddressModuleExpanded,
  activeAddressView,
  handleAddressSlotClick,
  SHORTLINKS_NAV_SLOTS,
  PASSWORD_NAV_SLOTS,
  QRCODE_NAV_SLOTS,
  ID_PHOTO_NAV_SLOTS,
  COLOR_NAV_SLOTS,
  CALCULATOR_NAV_SLOTS,
  COMPARE_NAV_SLOTS,
  NETWORK_PANEL_NAV_SLOTS,
  PROMPT_OPTIMIZER_NAV_SLOTS,
  ADDRESS_NAV_SLOTS,
}: ToolsSidebarViewProps) {
  return (<aside
      aria-label={t('tools.sidebar.title')}
      className="flex h-full min-h-0 w-full flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]"
    >
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Wrench size={18} className="shrink-0 text-[var(--text-secondary)]" />
          <h2 className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.sidebar.title')}
          </h2>
        </div>
        {onCollapse && (
          <Tooltip label={t('tools.sidebar.collapse')}>
            <IconButton
              label={t('tools.sidebar.collapse')}
              size="sm"
              onClick={onCollapse}
            >
              <PanelLeftClose size={15} />
            </IconButton>
          </Tooltip>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {/* First submodule: Short Links (tools/shortlinks) */}
        <div>
          <button
            type="button"
            aria-expanded={shortlinksModuleExpanded}
            onClick={toggleShortlinksModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'shortlinks' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  shortlinksModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Link2 size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.shortlinks.module_name')}</span>
            </div>
          </button>

          {shortlinksModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {SHORTLINKS_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'shortlinks' && activeShortlinksView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleShortlinksSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
        {/* Second submodule: Password Vault (tools/password) */}
        <div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-expanded={passwordModuleExpanded}
              onClick={togglePasswordModuleExpanded}
              className={cn(
                'flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
                'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                activeSubmodule === 'password' && 'text-[var(--text-primary)]',
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    'transition-transform duration-[var(--dur-fast)]',
                    passwordModuleExpanded ? 'rotate-90' : 'rotate-0',
                  )}
                >
                  <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                </span>
                <KeyRound size={16} className="shrink-0 text-[var(--accent)]" />
                <span className="truncate">{t('tools.password.module_name')}</span>
              </div>
            </button>
            {isUnlocked && (
              // The lock sits beside the row, not inside it: a button cannot hold a button, and a `span`
              // dressed up as one is reachable by mouse only.
              <Tooltip label={t('tools.password.door.lock_now')}>
                <IconButton size="sm" label={t('tools.password.door.lock_now')} onClick={() => { usePasswordVaultStore.getState().lock() }}>
                  <Lock size={13} />
                </IconButton>
              </Tooltip>
            )}
          </div>

          {passwordModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {PASSWORD_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected =
                  activeSubmodule === 'password' &&
                  (slot.id === 'backup_settings'
                    ? isBackupSettingsOpen
                    : slot.id === 'batch_operations'
                      ? isBatchOperationsOpen
                      : activePasswordView === slot.id)
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                    >
                      <Icon size={14} className="shrink-0" />
                      <span className="truncate">{t(slot.labelKey)}</span>
                    </button>
                  )
                })}

                {/* Group tree mounting slot */}
                <div
                  data-testid="tools-password-group-tree-slot"
                  className="mt-2 pt-2 border-t border-[var(--border-subtle)]"
                >
                  <GroupTree />
                </div>
              </div>
          )}
        </div>

        <div>
          <button
            type="button"
            aria-expanded={qrcodeModuleExpanded}
            onClick={toggleQrcodeModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'qrcode' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  qrcodeModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <QrCode size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.qrcode.module_name')}</span>
            </div>
          </button>

          {qrcodeModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {QRCODE_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'qrcode' && activeQrCodeView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleQrSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Fourth submodule: ID Photo Studio (tools/id_photo) */}
        <div>
          <button
            type="button"
            aria-expanded={idPhotoModuleExpanded}
            onClick={toggleIdPhotoModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'id_photo' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  idPhotoModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Camera size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.id_photo.module_name')}</span>
            </div>
          </button>

          {idPhotoModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {ID_PHOTO_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'id_photo' && activeIdPhotoView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleIdPhotoSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Fifth submodule: Color Assistant (tools/color) */}
        <div>
          <button
            type="button"
            aria-expanded={colorModuleExpanded}
            onClick={toggleColorModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'color' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  colorModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Palette size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.color.module_name')}</span>
            </div>
          </button>

          {colorModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {COLOR_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'color' && activeColorView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleColorSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Sixth submodule: Calculator (tools/calculator) */}
        <div>
          <button
            type="button"
            aria-expanded={calculatorModuleExpanded}
            onClick={toggleCalculatorModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'calculator' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  calculatorModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Calculator size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.calculator.module_name')}</span>
            </div>
          </button>

          {calculatorModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {CALCULATOR_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'calculator' && activeCalculatorView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleCalculatorSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Seventh submodule: Compare (tools/compare) */}
        <div>
          <button
            type="button"
            aria-expanded={compareModuleExpanded}
            onClick={toggleCompareModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'compare' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  compareModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Diff size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.compare.module_name')}</span>
            </div>
          </button>

          {compareModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {COMPARE_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'compare' && activeCompareView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleCompareSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Eighth submodule: Network Panel (tools/network_panel) */}
        <div>
          <button
            type="button"
            aria-expanded={networkPanelModuleExpanded}
            onClick={toggleNetworkPanelModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'network_panel' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  networkPanelModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Gauge size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.network_panel.module_name')}</span>
            </div>
          </button>

          {networkPanelModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {NETWORK_PANEL_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'network_panel' && activeNetworkPanelView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleNetworkPanelSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Ninth submodule: Prompt Optimizer (tools/prompt_optimizer) */}
        <div>
          <button
            type="button"
            aria-expanded={promptOptimizerModuleExpanded}
            onClick={togglePromptOptimizerModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'prompt_optimizer' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  promptOptimizerModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <Sparkles size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.prompt_optimizer.module_name')}</span>
            </div>
          </button>

          {promptOptimizerModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {PROMPT_OPTIMIZER_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'prompt_optimizer' && activePromptOptimizerView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handlePromptOptimizerSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div>
          <button
            type="button"
            aria-expanded={addressModuleExpanded}
            onClick={toggleAddressModuleExpanded}
            className={cn(
              'flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]',
              'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              activeSubmodule === 'address' && 'text-[var(--text-primary)]',
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  'transition-transform duration-[var(--dur-fast)]',
                  addressModuleExpanded ? 'rotate-90' : 'rotate-0',
                )}
              >
                <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" />
              </span>
              <MapPin size={16} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{t('tools.address.module_name')}</span>
            </div>
          </button>

          {addressModuleExpanded && (
            <div className="mt-1 ml-4 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
              {ADDRESS_NAV_SLOTS.map((slot) => {
                const Icon = slot.icon
                const isSelected = activeSubmodule === 'address' && activeAddressView === slot.id
                return (
                  <button
                    key={slot.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleAddressSlotClick(slot.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]',
                      'transition-[background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                      isSelected &&
                        'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]',
                    )}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{t(slot.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

      </div>
    </aside>);
}
