import { useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '../../components/primitives';
import { t } from '../../lib/i18n';
import { useExcalidrawSettings } from '../excalidraw/excalidraw-settings-store';
import { ExcalidrawAiSection } from './ExcalidrawAiSection';
import {
  BasicSection,
  SavingSection,
  UiSection,
  LinksSection,
  EmbedMarkdownSection,
} from './ExcalidrawGeneralSections';
import {
  EmbedFilesSection,
  ExtendedSection,
  FontsSection,
  MiscSection,
  AutomateSection,
  CompatibilitySection,
} from './ExcalidrawAdvancedSections';
import type { MessageKey } from '../../lib/i18n';


type CategoryId =
  | 'all'
  | 'basic'
  | 'saving'
  | 'ai'
  | 'ui'
  | 'links'
  | 'embed_md'
  | 'embed_files'
  | 'extended'
  | 'fonts'
  | 'misc'
  | 'automate'
  | 'compatibility';

interface CategoryTab {
  id: CategoryId;
  labelKey: MessageKey;
}

const CATEGORY_TABS: CategoryTab[] = [
  { id: 'all', labelKey: 'settings.excalidraw_cat_all' },
  { id: 'basic', labelKey: 'settings.excalidraw_cat_basic' },
  { id: 'saving', labelKey: 'settings.excalidraw_cat_saving' },
  { id: 'ai', labelKey: 'settings.excalidraw_cat_ai' },
  { id: 'ui', labelKey: 'settings.excalidraw_cat_ui' },
  { id: 'links', labelKey: 'settings.excalidraw_cat_links' },
  { id: 'embed_md', labelKey: 'settings.excalidraw_cat_embed_md' },
  { id: 'embed_files', labelKey: 'settings.excalidraw_cat_embed_files' },
  { id: 'extended', labelKey: 'settings.excalidraw_cat_extended' },
  { id: 'fonts', labelKey: 'settings.excalidraw_cat_fonts' },
  { id: 'misc', labelKey: 'settings.excalidraw_cat_misc' },
  { id: 'automate', labelKey: 'settings.excalidraw_cat_automate' },
  { id: 'compatibility', labelKey: 'settings.excalidraw_cat_compatibility' },
];

export function ExcalidrawSettings() {
  const settings = useExcalidrawSettings();
  const update = settings.updateSettings;

  const [activeCategory, setActiveCategory] = useState<CategoryId>('all');
  const containerRef = useRef<HTMLDivElement>(null);


  const handleSelectCategory = (id: CategoryId) => {
    setActiveCategory(id);
    if (id !== 'all') {
      const targetEl = containerRef.current?.querySelector(`[data-category-card="${id}"]`);
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  const shouldRenderSection = (id: CategoryId) => {
    return activeCategory === 'all' || activeCategory === id;
  };

  return (
    <div ref={containerRef} className="space-y-6">
      <div className="sticky top-0 z-10 -mx-1 bg-[var(--bg-overlay)] px-1 pb-3">
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1">
          {CATEGORY_TABS.map((tab) => {
            const isActive = activeCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectCategory(tab.id)}
                className={`whitespace-nowrap rounded-lg px-2.5 py-1 text-[length:var(--text-11-5)] font-medium transition-colors ${
                  isActive
                    ? 'bg-[var(--accent)] text-white shadow-xs'
                    : 'bg-[var(--bg-sunken)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t(tab.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {shouldRenderSection('basic') && <BasicSection settings={settings} update={update} />}

      {shouldRenderSection('saving') && <SavingSection settings={settings} update={update} />}


      {shouldRenderSection('ai') && <ExcalidrawAiSection settings={settings} update={update} />}

      {shouldRenderSection('ui') && <UiSection settings={settings} update={update} />}

      {shouldRenderSection('links') && <LinksSection settings={settings} update={update} />}

      {shouldRenderSection('embed_md') && <EmbedMarkdownSection settings={settings} update={update} />}

      {shouldRenderSection('embed_files') && <EmbedFilesSection settings={settings} update={update} />}

      {shouldRenderSection('extended') && <ExtendedSection settings={settings} update={update} />}

      {shouldRenderSection('fonts') && <FontsSection settings={settings} update={update} />}

      {shouldRenderSection('misc') && <MiscSection settings={settings} update={update} />}

      {shouldRenderSection('automate') && <AutomateSection settings={settings} update={update} />}

      {shouldRenderSection('compatibility') && <CompatibilitySection settings={settings} update={update} />}

      <div className="flex justify-end pt-4 border-t border-[var(--border-subtle)]">
        <Button size="sm" onClick={settings.resetSettings} className="text-xs text-[var(--text-tertiary)]">
          <RotateCcw size={13} className="mr-1.5" />
          {t('settings.excalidraw_reset_defaults')}
        </Button>
      </div>
    </div>
  );
}

