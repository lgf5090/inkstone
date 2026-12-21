/** Excalidraw settings sections for advanced configuration. */
import { Cpu, FileBox, Hash, PenTool, ShieldCheck, Type } from 'lucide-react';
import { Input, Segmented, SettingRow, Slider, Switch } from '../../components/form';
import { t } from '../../lib/i18n';
import type { ExcalidrawSettingsState } from '../excalidraw/excalidraw-settings-store';

interface SectionProps {
  settings: ExcalidrawSettingsState;
  update: ExcalidrawSettingsState['updateSettings'];
}

export function EmbedFilesSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="embed_files"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <FileBox size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_embedded_files')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_embedded_files_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_md_card_width')}
            description={t('settings.excalidraw_md_card_width_desc')}
          >
            <Input
              type="number"
              min={160}
              max={800}
              step={20}
              value={settings.mdCardWidth}
              onChange={(e) => update({ mdCardWidth: Number(e.target.value) || 280 })}
              className="w-32 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_md_card_height')}
            description={t('settings.excalidraw_md_card_height_desc')}
          >
            <Input
              type="number"
              min={80}
              max={600}
              step={20}
              value={settings.mdCardHeight}
              onChange={(e) => update({ mdCardHeight: Number(e.target.value) || 160 })}
              className="w-32 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_md_one_click_edit')}
            description={t('settings.excalidraw_md_one_click_edit_desc')}
          >
            <Switch
              checked={settings.markdownNodeOneClickEditing}
              onChange={(val) => update({ markdownNodeOneClickEditing: val })}
              label={t('settings.excalidraw_md_one_click_edit')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_pdf_import_scale')}
            description={t('settings.excalidraw_pdf_import_scale_desc')}
          >
            <div className="flex items-center gap-3 w-48">
              <Slider
                min={0.5}
                max={3.0}
                step={0.25}
                value={settings.pdfImportScale}
                onChange={(val) => update({ pdfImportScale: val })}
                className="flex-1"
              />
              <span className="font-mono text-xs text-[var(--text-secondary)] w-8 text-right">
                {`${settings.pdfImportScale.toFixed(2)}x`}
              </span>
            </div>
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_pdf_border_box')}
            description={t('settings.excalidraw_pdf_border_box_desc')}
          >
            <Switch
              checked={settings.pdfBorderBox}
              onChange={(val) => update({ pdfBorderBox: val })}
              label={t('settings.excalidraw_pdf_border_box')}
            />
          </SettingRow>
        </section>);
}

export function ExtendedSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="extended"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <PenTool size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_extended')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_extended_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_num_custom_pens')}
            description={t('settings.excalidraw_num_custom_pens_desc')}
          >
            <Segmented
              value={String(settings.numberOfCustomPens)}
              onChange={(val) => update({ numberOfCustomPens: Number(val) || 0 })}
              options={[
                { value: '0', label: '0' },
                { value: '2', label: '2' },
                { value: '5', label: '5' },
                { value: '10', label: '10' },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_default_stroke_width')}
            description={t('settings.excalidraw_default_stroke_width_desc')}
          >
            <Segmented
              value={String(settings.defaultStrokeWidth)}
              onChange={(val) => update({ defaultStrokeWidth: Number(val) || 1 })}
              options={[
                { value: '1', label: t('settings.excalidraw_stroke_thin') },
                { value: '2', label: t('settings.excalidraw_stroke_medium') },
                { value: '3', label: t('settings.excalidraw_stroke_bold') },
                { value: '4', label: t('settings.excalidraw_stroke_extra') },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_default_fill_style')}
            description={t('settings.excalidraw_default_fill_style_desc')}
          >
            <Segmented
              value={settings.defaultFillStyle}
              onChange={(val) =>
                update({
                  defaultFillStyle: val as 'transparent' | 'semi' | 'solid' | 'cross-hatch',
                })
              }
              options={[
                { value: 'transparent', label: t('settings.excalidraw_fill_transparent') },
                { value: 'semi', label: t('settings.excalidraw_fill_semi') },
                { value: 'solid', label: t('settings.excalidraw_fill_solid') },
                { value: 'cross-hatch', label: t('settings.excalidraw_fill_crosshatch') },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_default_roughness')}
            description={t('settings.excalidraw_default_roughness_desc')}
          >
            <Segmented
              value={String(settings.defaultRoughness)}
              onChange={(val) => update({ defaultRoughness: Number(val) || 1 })}
              options={[
                { value: '0', label: t('settings.excalidraw_roughness_architect') },
                { value: '1', label: t('settings.excalidraw_roughness_artist') },
                { value: '2', label: t('settings.excalidraw_roughness_cartoonist') },
              ]}
            />
          </SettingRow>
        </section>);
}

export function FontsSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="fonts"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Type size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_fonts')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_fonts_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_default_font_family')}
            description={t('settings.excalidraw_default_font_family_desc')}
          >
            <Segmented
              value={String(settings.defaultFontFamily)}
              onChange={(val) => update({ defaultFontFamily: Number(val) || 1 })}
              options={[
                { value: '1', label: t('settings.excalidraw_font_virgil') },
                { value: '2', label: t('settings.excalidraw_font_cascadia') },
                { value: '3', label: t('settings.excalidraw_font_excalifont') },
                { value: '4', label: t('settings.excalidraw_font_cjk') },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_default_font_size')}
            description={t('settings.excalidraw_default_font_size_desc')}
          >
            <Segmented
              value={String(settings.defaultFontSize)}
              onChange={(val) => update({ defaultFontSize: Number(val) || 20 })}
              options={[
                { value: '16', label: '16px' },
                { value: '20', label: '20px' },
                { value: '28', label: '28px' },
                { value: '36', label: '36px' },
              ]}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_load_chinese_fonts')}
            description={t('settings.excalidraw_load_chinese_fonts_desc')}
          >
            <Switch
              checked={settings.loadChineseFonts}
              onChange={(val) => update({ loadChineseFonts: val })}
              label={t('settings.excalidraw_load_chinese_fonts')}
            />
          </SettingRow>
        </section>);
}

export function MiscSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="misc"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Hash size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_misc')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_misc_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_latex_boilerplate')}
            description={t('settings.excalidraw_latex_boilerplate_desc')}
          >
            <Input
              value={settings.latexBoilerplate}
              onChange={(e) => update({ latexBoilerplate: e.target.value })}
              className="w-48 text-xs font-mono"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_latex_font_size')}
            description={t('settings.excalidraw_latex_font_size_desc')}
          >
            <Input
              type="number"
              min={12}
              max={72}
              value={settings.latexFontSize}
              onChange={(e) => update({ latexFontSize: Number(e.target.value) || 24 })}
              className="w-32 text-xs"
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_property_suggestions')}
            description={t('settings.excalidraw_property_suggestions_desc')}
          >
            <Switch
              checked={settings.loadPropertySuggestions}
              onChange={(val) => update({ loadPropertySuggestions: val })}
              label={t('settings.excalidraw_property_suggestions')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_file_tag')}
            description={t('settings.excalidraw_file_tag_desc')}
          >
            <Input
              value={settings.experimentalFileTag}
              onChange={(e) => update({ experimentalFileTag: e.target.value })}
              placeholder="excalidraw"
              className="w-48 text-xs"
            />
          </SettingRow>
        </section>);
}

export function AutomateSection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="automate"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <Cpu size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_automate')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_automate_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_enable_onload_scripts')}
            description={t('settings.excalidraw_enable_onload_scripts_desc')}
          >
            <Switch
              checked={settings.enableOnloadScripts}
              onChange={(val) => update({ enableOnloadScripts: val })}
              label={t('settings.excalidraw_enable_onload_scripts')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_enable_save_hooks')}
            description={t('settings.excalidraw_enable_save_hooks_desc')}
          >
            <Switch
              checked={settings.enableSaveHooks}
              onChange={(val) => update({ enableSaveHooks: val })}
              label={t('settings.excalidraw_enable_save_hooks')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_startup_script_path')}
            description={t('settings.excalidraw_startup_script_path_desc')}
          >
            <Input
              value={settings.startupScriptPath}
              onChange={(e) => update({ startupScriptPath: e.target.value })}
              placeholder="startup.js"
              className="w-48 text-xs"
            />
          </SettingRow>
        </section>);
}

export function CompatibilitySection({ settings, update }: SectionProps) {
  return (<section
          data-category-card="compatibility"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-4 shadow-2xs"
        >
          <div className="border-b border-[var(--border-subtle)] pb-2">
            <h3 className="flex items-center gap-2 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              <ShieldCheck size={16} className="text-[var(--accent)]" />
              {t('settings.excalidraw_section_compatibility')}
            </h3>
            <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('settings.excalidraw_section_compatibility_desc')}
            </p>
          </div>

          <SettingRow
            title={t('settings.excalidraw_compatibility_mode')}
            description={t('settings.excalidraw_compatibility_mode_desc')}
          >
            <Switch
              checked={settings.compatibilityMode}
              onChange={(val) => update({ compatibilityMode: val })}
              label={t('settings.excalidraw_compatibility_mode')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_embed_md_comments')}
            description={t('settings.excalidraw_embed_md_comments_desc')}
          >
            <Switch
              checked={settings.embedMarkdownCommentLinks}
              onChange={(val) => update({ embedMarkdownCommentLinks: val })}
              label={t('settings.excalidraw_embed_md_comments')}
            />
          </SettingRow>

          <SettingRow
            title={t('settings.excalidraw_sync_excalidraw')}
            description={t('settings.excalidraw_sync_excalidraw_desc')}
          >
            <Switch
              checked={settings.syncExcalidraw}
              onChange={(val) => update({ syncExcalidraw: val })}
              label={t('settings.excalidraw_sync_excalidraw')}
            />
          </SettingRow>
        </section>);
}
