import { lazy, memo, Suspense, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, Braces, BrainCircuit, Brush, Cloud, Database, FileCode, FilePlus2, Info, Keyboard, Link2, ListChecks, ListTodo, Network, Palette, PenLine, RefreshCw, Rss, ScanSearch, Search, TableProperties, Type, UserRound, X, WandSparkles, Zap } from 'lucide-react';
import { ACCENTS } from '@shared/constants';
import { cn } from '../../lib/cn';
import { splitByRanges } from '../../lib/fuzzy';
import { Input } from '../../components/form';
import { useFilterInput } from '../../components/FilterInput';
import { Tooltip, useDialogFocus, useEscape, useLockScroll } from '../../components/overlay';
import { Button, IconButton } from '../../components/primitives';
import { SettingsLoading } from './SettingsLoading';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { AppearanceSettings } from './AppearanceSettings';
import { useUi } from '../../store/ui';
import { useSession } from '../../store/session';
import { useLocale, useLocaleResources } from '../../lib/i18n';
import { UI_STORAGE_KEY } from '../../lib/runtime';
import { scheduleSettingsWarmup, settingsLoaders, warmSettingsSection, type SettingsSection } from './sections';
import { countBySection, searchSettings, type SettingsSearchHit } from './settingsSearch';
import { t } from "../../lib/i18n";
import { usePinyinVersion } from '../../lib/pinyin'
type Section = SettingsSection;
const AppearancePage = memo(AppearanceSettings);
/**
 * How long the row a search jumped to keeps its flash.
 *
 * This is the duration `ink-settings-target` and `ink-settings-outline` are given in `app.css`, not a
 * matter of taste: the attribute those selectors hang on has to outlive the animation that reads it, or
 * the row stops mid-fade and reads as a highlight that was interrupted.
 */
const TARGET_FLASH_MS = 1600;
/** How often the panel looks again for a row whose page is still arriving. */
const TARGET_LOCATE_POLL_MS = 80;
/** How many visited pages stay mounted behind the active one. */
const VISITED_SECTION_LIMIT = 4;
export const SECTIONS: {
    id: Section;
    label: () => string;
    icon: React.ReactNode;
}[] = [
    { id: 'appearance', label: () => t("settings.appearance"), icon: <Palette size={14}/> },
    { id: 'editor', label: () => t("settings.editor"), icon: <Type size={14}/> },
    { id: 'properties', label: () => t("settings.properties"), icon: <Braces size={14}/> },
    { id: 'notes', label: () => t("settings.new_notes"), icon: <FilePlus2 size={14}/> },
    { id: 'search', label: () => t("settings.search"), icon: <ScanSearch size={14}/> },
    { id: 'backup', label: () => t("settings.backup"), icon: <Cloud size={14}/> },
    { id: 'sync', label: () => t("settings.sync"), icon: <RefreshCw size={14}/> },
    { id: 'mcp', label: () => t("settings.mcp"), icon: <BrainCircuit size={14}/> },
    { id: 'account', label: () => t("settings.account"), icon: <UserRound size={14}/> },
    { id: 'data', label: () => t("settings.data"), icon: <Database size={14}/> },
    { id: 'shares', label: () => t("share.shared_notes"), icon: <Link2 size={14}/> },
    { id: 'automation', label: () => t("settings.automation"), icon: <Zap size={14}/> },
    { id: 'templater', label: () => t("settings.templater"), icon: <FileCode size={14}/> },
    { id: 'queries', label: () => t("settings.dataview"), icon: <TableProperties size={14}/> },
    { id: 'tasks', label: () => t("settings.tasks"), icon: <ListTodo size={14}/> },
    { id: 'linter', label: () => t("settings.markdown_linter"), icon: <WandSparkles size={14}/> },
    { id: 'excalidraw', label: () => t("settings.excalidraw"), icon: <Brush size={14}/> },
    { id: 'mindmap', label: () => t("settings.mindmap_title"), icon: <Network size={14}/> },
    { id: 'ink', label: () => t("settings.ink_title"), icon: <PenLine size={14}/> },
    { id: 'reading', label: () => t("settings.reading_title"), icon: <BookOpen size={14}/> },
    { id: 'rss', label: () => t("settings.rss"), icon: <Rss size={14}/> },
    { id: 'todo', label: () => t("todo.title"), icon: <ListChecks size={14}/> },
    { id: 'about', label: () => t("settings.about"), icon: <Info size={14}/> },
];
function HitTitle({ hit }: {
    hit: SettingsSearchHit;
}) {
    return <>
      {splitByRanges(hit.title, hit.ranges).map((part, index) => part.hit
        ? <mark key={index} className="rounded-[2px] bg-[var(--accent-softer)] font-semibold text-[var(--accent-on-soft)]">{part.text}</mark>
        : <span key={index}>{part.text}</span>)}
    </>;
}
/**
 * Whether the last settings change has reached the server.
 *
 * Writes are debounced and retried, and a retry is silent when the change was the reader's own — so
 * without this line a switch that has not been saved yet is indistinguishable from one that has.
 */
function SettingsSaveState() {
    const state = useSession((s) => s.settingsSaveState);
    if (state === 'idle')
        return null;
    return <span role="status" aria-live="polite" className={cn('shrink-0 text-[length:var(--text-10-5)]', state === 'error' ? 'text-[var(--danger)]' : 'text-[var(--text-quaternary)]')}>
      {state === 'saving' ? t("settings.saving") : state === 'saved' ? t("settings.saved") : t("settings.save_failed")}
    </span>;
}
export function SettingsPanel({ onClose }: {
    onClose: () => void;
}) {
    const userId = useSession((s) => s.user?.id);
    const storageKey = `${UI_STORAGE_KEY}:settings-section:${userId ?? 'anonymous'}`;
    const [section, setSection] = useState<Section>(() => {
        try {
            const saved = localStorage.getItem(storageKey);
            return SECTIONS.find((item) => item.id === saved)?.id ?? 'appearance';
        } catch { return 'appearance'; }
    });
    const [visited, setVisited] = useState<Section[]>([section]);
    // A visited page stays mounted so returning to it keeps scroll and any half-filled field, but the
    // heaviest pages hold editors and canvases: an unbounded list would keep every one of them alive for
    // the rest of the session. Four is the number of pages a reader moves between without noticing a
    // remount; the fifth-oldest is dropped and rebuilt from saved settings when it comes back.
    const selectSection = (next: Section) => {
        warmSettingsSection(next);
        setVisited((current) => [...current.filter((page) => page !== next), next].slice(-VISITED_SECTION_LIMIT));
        setSection(next);
        // Remembering which panel was last open, after `setSection` has switched to it and
        // `warmSettingsSection` has started the load. A refused write only means the next open starts at
        // the fallback the read above already answers with.
        try { localStorage.setItem(storageKey, next); } catch { /* Remembering the last panel is best-effort; the fallback section is still shown. */ }
    };
    const openPanel = useUi((s) => s.openPanel);
    const panelRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const resultsRef = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState('');
    const [target, setTarget] = useState<{
        page: Section;
        title: string;
    } | null>(null);
    const locale = useLocale();
    const resources = useLocaleResources();
    const deferredQuery = useDeferredValue(query);
    const searching = query.trim().length > 0;
    const pinyinVersion = usePinyinVersion()
    const hits = useMemo(() => searchSettings(deferredQuery), [deferredQuery, locale, resources, pinyinVersion]);
    const counts = useMemo(() => countBySection(hits), [hits]);
    const groups = useMemo(() => SECTIONS
      .map((item) => ({ item, rows: hits.filter((hit) => hit.entry.section === item.id) }))
      .filter((group) => group.rows.length > 0), [hits]);
    const visibleSections = searching ? SECTIONS.filter((item) => counts.has(item.id)) : SECTIONS;
    const focusableSection = visibleSections.some((item) => item.id === section) ? section : visibleSections[0]?.id;
    const titleId = useId();
    const focusSearch = () => {
        searchRef.current?.focus();
        searchRef.current?.select();
    };
    const openHit = (hit: SettingsSearchHit) => {
        setQuery('');
        setTarget({ page: hit.entry.section, title: hit.title });
        selectSection(hit.entry.section);
    };
    const focusResults = (step: 1 | -1) => {
        const nodes = [...resultsRef.current?.querySelectorAll<HTMLElement>('[data-settings-hit]') ?? []];
        if (!nodes.length)
            return false;
        const current = document.activeElement;
        const index = nodes.indexOf(current as HTMLElement);
        const next = step > 0
            ? nodes[index + 1] ?? nodes[0]
            : nodes[index - 1] ?? nodes[nodes.length - 1];
        next?.focus();
        return true;
    };
    // The box takes the app-wide filter contract — Escape takes the text back out, a composing input
    // method keeps its own keys, and no other keystroke reaches a shortcut while a term is being typed
    // — and keeps the panel's own arrows: ArrowDown and Enter walk into the result list. Escape with
    // nothing to clear belongs to the dialog, so it is released rather than swallowed.
    const { field, clear } = useFilterInput({
        value: query,
        inputRef: searchRef,
        escapeWhenEmpty: 'release',
        onClear: () => setQuery(''),
        onKeyDown: (event) => {
            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
                event.preventDefault();
                focusSearch();
                return;
            }
            if (event.key === 'ArrowDown') {
                if (focusResults(1))
                    event.preventDefault();
                return;
            }
            if (event.key === 'Enter' && hits[0]) {
                event.preventDefault();
                openHit(hits[0]);
            }
        },
    });
    useEscape(true, () => {
        if (searching)
            clear();
        else
            onClose();
    });
    useLockScroll(true);
    useDialogFocus(true, panelRef);
    useEffect(() => { scheduleSettingsWarmup(0) }, []);
    useEffect(() => {
        if (!target)
            return;
        let timer = 0;
        let tries = 0;
        const flash = (node: HTMLElement, kind: string, scroll: boolean) => {
            if (scroll)
                node.scrollIntoView({ block: 'center', behavior: 'smooth' });
            node.dataset.settingsTarget = kind;
            window.setTimeout(() => { delete node.dataset.settingsTarget; }, TARGET_FLASH_MS);
        };
        const openAncestors = (row: HTMLElement) => {
            for (let details = row.closest('details'); details; details = details.parentElement?.closest('details') ?? null)
                details.open = true;
        };
        const attempt = () => {
            const page = panelRef.current?.querySelector<HTMLElement>(`[data-settings-page="${target.page}"]`);
            const row = page
                ? [...page.querySelectorAll<HTMLElement>('[data-setting-title]')]
                    .find((node) => node.dataset.settingTitle === target.title)
                : null;
            if (row) {
                openAncestors(row);
                flash(row, 'row', true);
                setTarget(null);
                return;
            }
            tries += 1;
            const settled = page
                && (page.querySelector('[data-setting-title]') || page.querySelector('[role="alert"]'));
            if (settled || tries > 40) {
                if (page)
                    flash(page, 'section', false);
                setTarget(null);
                return;
            }
            timer = window.setTimeout(attempt, TARGET_LOCATE_POLL_MS);
        };
        attempt();
        return () => window.clearTimeout(timer);
    }, [target]);
    return createPortal(<div className="app-viewport-fixed fixed z-[var(--z-panel)] flex items-center justify-center md:p-8">
      <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden="true"/>

      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            focusSearch();
        }
      }} className="anim-pop relative flex h-full w-full max-w-[880px] flex-col overflow-hidden bg-[var(--bg-overlay)] pt-[env(safe-area-inset-top)] shadow-[var(--shadow-modal)] outline-none md:max-h-[min(720px,calc(var(--app-viewport-height,100dvh)-4rem))] md:flex-row md:rounded-[var(--r-2xl)] md:border md:border-[var(--border-default)] md:pt-0">
        { }
        <nav className="flex w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 md:w-[172px] md:border-r md:border-b-0">
          <div className="flex items-center justify-between gap-2 px-2">
            <div id={titleId} className="py-1.5 text-[length:var(--text-13-5)] font-semibold tracking-[-0.012em] md:py-2.5">{t("common.settings")}</div>
            <SettingsSaveState/>
          </div>
          <div className="mb-2 md:mb-2.5">
            <Input {...field} type="text" value={query} spellCheck={false} autoComplete="off" placeholder={t("settings.search_placeholder")} aria-label={t("settings.search_placeholder")} onChange={(event) => setQuery(event.target.value)} leading={<Search size={13} aria-hidden="true" className="pointer-events-none"/>} trailing={searching
              ? <IconButton label={t("settings.search_clear")} size="sm" onClick={clear}>
                  <X size={12}/>
                </IconButton>
              : null}/>
          </div>
          <div data-settings-sections="" onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')
                return;
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (index < 0)
                return;
            const next = event.key === 'Home'
                ? 0
                : event.key === 'End'
                    ? buttons.length - 1
                    : event.key === 'ArrowDown'
                        ? (index + 1) % buttons.length
                        : (index - 1 + buttons.length) % buttons.length;
            event.preventDefault();
            buttons[next]?.focus();
        }} className="flex gap-1 overflow-x-auto pb-1 md:block md:min-h-0 md:space-y-px md:overflow-y-auto md:overscroll-contain md:pb-0 md:pr-1 md:[scrollbar-gutter:stable]">
            {visibleSections.map((item) => (<button key={item.id} type="button" data-settings-section={item.id} tabIndex={item.id === focusableSection ? 0 : -1} aria-current={section === item.id && !searching ? 'page' : undefined} onPointerEnter={() => warmSettingsSection(item.id)} onFocus={() => warmSettingsSection(item.id)} onClick={() => {
              setQuery('');
              selectSection(item.id);
            }} className={cn('flex h-10 shrink-0 items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] md:h-[30px] md:w-full md:gap-2.5 md:px-2', 'transition-colors duration-[var(--dur-fast)]', section === item.id && !searching
                ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}>
                <span className={cn('shrink-0', section === item.id && !searching ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
                  {item.icon}
                </span>
                {item.label()}
                {searching && <span className="ml-auto hidden shrink-0 text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)] md:inline">{counts.get(item.id)}</span>}
              </button>))}
            <button type="button" onClick={() => {
                onClose();
                openPanel('shortcuts');
            }} className="flex h-10 shrink-0 items-center gap-2.5 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] md:hidden">
              <Keyboard size={14}/>{t("settings.keyboard_shortcuts")}
            </button>
          </div>

          <button type="button" onClick={() => {
            onClose();
            openPanel('shortcuts');
        }} className="mt-auto hidden h-[30px] w-full shrink-0 items-center gap-2.5 rounded-[var(--r-md)] px-2 text-left text-[length:var(--text-12-5)] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] md:flex">
            <Keyboard size={14}/>{t("settings.keyboard_shortcuts")}</button>
        </nav>

        { }
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 md:px-5">
            <h2 className="text-[length:var(--text-14)] font-semibold tracking-[-0.012em]">
              {searching ? t("settings.search_results") : SECTIONS.find((s) => s.id === section)?.label()}
            </h2>
            <Tooltip label={t("common.close")} combo="escape" side="left">
              <IconButton label={t("common.close")} size="sm" onClick={onClose}>
                <X size={15}/>
              </IconButton>
            </Tooltip>
          </header>

          {searching && <div ref={resultsRef} role="region" aria-label={t("settings.search_results")} onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (focusResults(event.key === 'ArrowDown' ? 1 : -1))
                    event.preventDefault();
            }
            else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                searchRef.current?.focus();
            }
          }} className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-[calc(16px+env(safe-area-inset-bottom))] md:px-5 md:py-4">
            {hits.length === 0
              ? <p className="py-10 text-center text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">{t("settings.search_no_results")}</p>
              : <>
                  <p aria-live="polite" className="mb-3 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t("settings.search_found", { count: hits.length })}</p>
                  {groups.map((group) => (<section key={group.item.id} className="mb-4 last:mb-0">
                      <h3 className="mb-1 flex items-center gap-1.5 text-[length:var(--text-11)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
                        <span className="shrink-0">{group.item.icon}</span>
                        {group.item.label()}
                      </h3>
                      {group.rows.map((hit) => (<button key={`${hit.entry.section}:${hit.entry.titleKey}`} type="button" data-settings-hit="" onClick={() => openHit(hit)} className="flex w-full items-start gap-3 rounded-[var(--r-md)] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none">
                          <span className="min-w-0 flex-1">
                            <span className="block text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                              <HitTitle hit={hit}/>
                            </span>
                            {hit.detail && <span className="mt-0.5 block truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{hit.detail}</span>}
                          </span>
                        </button>))}
                    </section>))}
                </>}
          </div>}

          {visited.map((page) => (<div key={page} data-settings-page={page} hidden={page !== section || searching} inert={page !== section || searching} aria-hidden={page !== section || searching} className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-3 pb-[calc(16px+env(safe-area-inset-bottom))] md:px-5 md:py-4 md:[scrollbar-gutter:stable]', (page !== section || searching) && 'hidden')}>
            {page === 'appearance' ? <AppearancePage accents={ACCENTS}/> : <SettingsPage section={page}/>}
          </div>))}
        </div>
      </div>
    </div>, document.body);
}

export const SettingsPage = memo(function SettingsPage({ section }: { section: Exclude<Section, 'appearance'> }) {
    const [attempt, setAttempt] = useState(0);
    const Page = useMemo(() => lazy(settingsLoaders[section]), [section, attempt]);
    return (<ErrorBoundary key={attempt} fallback={<div role="alert" className="space-y-3 py-4 text-[length:var(--text-12-5)] text-[var(--text-secondary)]">
      <p>{t('app.section_unavailable')}</p>
      <Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{t('common.retry')}</Button>
    </div>}>
      <Suspense fallback={<SettingsLoading />}><Page /></Suspense>
    </ErrorBoundary>);
});
