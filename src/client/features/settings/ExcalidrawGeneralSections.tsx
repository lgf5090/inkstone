/** Excalidraw settings sections for general configuration. */
import { FileText, Folder, Layout, Link2, Save } from 'lucide-react';
import { Input, Segmented, SettingRow, Slider, Switch } from '../../components/form';
import { t } from '../../lib/i18n';
import type { ExcalidrawSettingsState } from '../excalidraw/excalidraw-settings-store';

interface SectionProps {
  settings: ExcalidrawSettingsState;
  update: ExcalidrawSettingsState['updateSettings'];
}

export function BasicSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="basic"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Folder size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_basic')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_basic_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_folder')}
            description={t('settings.excalidraw_folder_desc')}
          >
            <Input
              value={settings.folder}
              onChange={(e) => update({ folder: e.target.value })}
              placeholder="drawings"
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_template_path')}
            description={t('settings.excalidraw_template_path_desc')}
          >
            <Input
              value={settings.templateFilePath}
              onChange={(e) => update({ templateFilePath: e.target.value })}
              placeholder="drawing-template.md"
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_script_folder')}
            description={t('settings.excalidraw_script_folder_desc')}
          >
            <Input
              value={settings.scriptFolderPath}
              onChange={(e) => update({ scriptFolderPath: e.target.value })}
              placeholder="excalidraw"
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_show_release_notes')}
            description={t('settings.excalidraw_show_release_notes_desc')}
          >
            <Switch
              checked={settings.showReleaseNotes}
              onChange={(val) => update({ showReleaseNotes: val })}
              label={t('settings.excalidraw_show_release_notes')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_compress')}
            description={t('settings.excalidraw_compress_desc')}
          >
            <Switch
              checked={settings.compress}
              onChange={(val) => update({ compress: val })}
              label={t('settings.excalidraw_compress')}
            />
          </SettingRow>
        </section>);
}

export function SavingSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="saving"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Save size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_saving')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_saving_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_autosave_interval')}
            description={t('settings.excalidraw_autosave_interval_desc')}
          >
            <Input
              type="number"
              min={200}
              max={5000}
              step={100}
              value={settings.autoSaveIntervalMs}
              onChange={(e) => update({ autoSaveIntervalMs: Number(e.target.value) || 600 })}
              className="w-32 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_filename_prefix')}
            description={t('settings.excalidraw_filename_prefix_desc')}
          >
            <Input
              value={settings.drawingFilenamePrefix}
              onChange={(e) => update({ drawingFilenamePrefix: e.target.value })}
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_filename_date_format')}
            description={t('settings.excalidraw_filename_date_format_desc')}
          >
            <Input
              value={settings.drawingFilenameDateFormat}
              onChange={(e) => update({ drawingFilenameDateFormat: e.target.value })}
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_use_extension')}
            description={t('settings.excalidraw_use_extension_desc')}
          >
            <Switch
              checked={settings.useExcalidrawExtension}
              onChange={(val) => update({ useExcalidrawExtension: val })}
              label={t('settings.excalidraw_use_extension')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_embed_prefix_filename')}
            description={t('settings.excalidraw_embed_prefix_filename_desc')}
          >
            <Switch
              checked={settings.drawingEmbedPrefixWithFilename}
              onChange={(val) => update({ drawingEmbedPrefixWithFilename: val })}
              label={t('settings.excalidraw_embed_prefix_filename')}
            />
          </SettingRow>
        </section>);
}

export function UiSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="ui"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Layout size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_ui_behavior')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_ui_behavior_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_match_theme')}
            description={t('settings.excalidraw_match_theme_desc')}
          >
            <Switch
              checked={settings.matchTheme}
              onChange={(val) => update({ matchTheme: val })}
              label={t('settings.excalidraw_match_theme')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_dynamic_styling')}
            description={t('settings.excalidraw_dynamic_styling_desc')}
          >
            <Switch
              checked={settings.dynamicStyling}
              onChange={(val) => update({ dynamicStyling: val })}
              label={t('settings.excalidraw_dynamic_styling')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_lefthanded')}
            description={t('settings.excalidraw_lefthanded_desc')}
          >
            <Switch
              checked={settings.leftHandedMode}
              onChange={(val) => update({ leftHandedMode: val })}
              label={t('settings.excalidraw_lefthanded')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_default_mode')}
            description={t('settings.excalidraw_default_mode_desc')}
          >
            <Segmented
              value={settings.defaultMode}
              onChange={(val) => update({ defaultMode: val as 'normal' | 'zen' | 'view' })}
              options={[
                { value: 'normal', label: t('settings.excalidraw_mode_normal') },
                { value: 'zen', label: t('settings.excalidraw_mode_zen') },
                { value: 'view', label: t('settings.excalidraw_mode_view') },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_grid_mode')}
            description={t('settings.excalidraw_grid_mode_desc')}
          >
            <Switch
              checked={settings.gridModeEnabled}
              onChange={(val) => update({ gridModeEnabled: val })}
              label={t('settings.excalidraw_grid_mode')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_grid_size')}
            description={t('settings.excalidraw_grid_size_desc')}
          >
            <Segmented
              value={String(settings.gridSize)}
              onChange={(val) => update({ gridSize: Number(val) || 20 })}
              options={[
                { value: '10', label: '10px' },
                { value: '20', label: '20px' },
                { value: '40', label: '40px' },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_grid_snap')}
            description={t('settings.excalidraw_grid_snap_desc')}
          >
            <Switch
              checked={settings.gridSnap}
              onChange={(val) => update({ gridSnap: val })}
              label={t('settings.excalidraw_grid_snap')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_disable_double_click_edit')}
            description={t('settings.excalidraw_disable_double_click_edit_desc')}
          >
            <Switch
              checked={settings.disableDoubleClickTextEditing}
              onChange={(val) => update({ disableDoubleClickTextEditing: val })}
              label={t('settings.excalidraw_disable_double_click_edit')}
            />
          </SettingRow>
        </section>);
}

export function LinksSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="links"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Link2 size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_links')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_links_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_link_brackets')}
            description={t('settings.excalidraw_link_brackets_desc')}
          >
            <Switch
              checked={settings.linkBrackets}
              onChange={(val) => update({ linkBrackets: val })}
              label={t('settings.excalidraw_link_brackets')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_link_prefix')}
            description={t('settings.excalidraw_link_prefix_desc')}
          >
            <Input
              value={settings.linkPrefix}
              onChange={(e) => update({ linkPrefix: e.target.value })}
              placeholder={t('settings.excalidraw_placeholder_emoji')}
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_url_prefix')}
            description={t('settings.excalidraw_url_prefix_desc')}
          >
            <Input
              value={settings.urlPrefix}
              onChange={(e) => update({ urlPrefix: e.target.value })}
              placeholder={t('settings.excalidraw_placeholder_emoji')}
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_link_opacity')}
            description={t('settings.excalidraw_link_opacity_desc')}
          >
            <div className="flex items-center gap-3 w-48">
              <Slider
                min={0}
                max={1}
                step={0.05}
                value={settings.linkIndicatorOpacity}
                onChange={(val) => update({ linkIndicatorOpacity: val })}
                className="flex-1"
              />
              <span className="font-mono text-xs text-[var(--text-secondary)] w-8 text-right">
                {settings.linkIndicatorOpacity.toFixed(2)}
              </span>
            </div>
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_allow_ctrl_click')}
            description={t('settings.excalidraw_allow_ctrl_click_desc')}
          >
            <Switch
              checked={settings.allowCtrlClick}
              onChange={(val) => update({ allowCtrlClick: val })}
              label={t('settings.excalidraw_allow_ctrl_click')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_open_in_adjacent')}
            description={t('settings.excalidraw_open_in_adjacent_desc')}
          >
            <Switch
              checked={settings.openInAdjacentPane}
              onChange={(val) => update({ openInAdjacentPane: val })}
              label={t('settings.excalidraw_open_in_adjacent')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_parse_todo')}
            description={t('settings.excalidraw_parse_todo_desc')}
          >
            <Switch
              checked={settings.parseTODO}
              onChange={(val) => update({ parseTODO: val })}
              label={t('settings.excalidraw_parse_todo')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_todo_prefix')}
            description={t('settings.excalidraw_todo_prefix_desc')}
          >
            <Input
              value={settings.todo}
              onChange={(e) => update({ todo: e.target.value })}
              className="w-48 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_done_prefix')}
            description={t('settings.excalidraw_done_prefix_desc')}
          >
            <Input
              value={settings.done}
              onChange={(e) => update({ done: e.target.value })}
              className="w-48 text-xs"
            />
          </SettingRow>
        </section>);
}

export function EmbedMarkdownSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="embed_md"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <FileText size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_embedded_in_md')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_embedded_in_md_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_default_embed_mode')}
            description={t('settings.excalidraw_default_embed_mode_desc')}
          >
            <Segmented
              value={settings.defaultCardEmbedMode}
              onChange={(val) => update({ defaultCardEmbedMode: val as 'interactive' | 'image' })}
              options={[
                { value: 'interactive', label: t('settings.excalidraw_embed_interactive') },
                { value: 'image', label: t('settings.excalidraw_embed_static') },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_embed_card_height')}
            description={t('settings.excalidraw_embed_card_height_desc')}
          >
            <Input
              type="number"
              min={200}
              max={1200}
              step={20}
              value={settings.embedCardHeight}
              onChange={(e) => update({ embedCardHeight: Number(e.target.value) || 520 })}
              className="w-32 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_embed_match_theme')}
            description={t('settings.excalidraw_embed_match_theme_desc')}
          >
            <Switch
              checked={settings.embedMatchTheme}
              onChange={(val) => update({ embedMatchTheme: val })}
              label={t('settings.excalidraw_embed_match_theme')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_export_with_bg')}
            description={t('settings.excalidraw_export_with_bg_desc')}
          >
            <Switch
              checked={settings.exportWithBackground}
              onChange={(val) => update({ exportWithBackground: val })}
              label={t('settings.excalidraw_export_with_bg')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_png_scale')}
            description={t('settings.excalidraw_png_scale_desc')}
          >
            <Segmented
              value={String(settings.pngExportScale)}
              onChange={(val) => update({ pngExportScale: Number(val) || 2 })}
              options={[
                { value: '1', label: '1x' },
                { value: '2', label: '2x' },
                { value: '3', label: '3x' },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_export_padding')}
            description={t('settings.excalidraw_export_padding_desc')}
          >
            <Input
              type="number"
              min={0}
              max={100}
              value={settings.exportPaddingSVG}
              onChange={(e) => update({ exportPaddingSVG: Number(e.target.value) || 10 })}
              className="w-32 text-xs"
            />
          </SettingRow>
        </section>);
}
