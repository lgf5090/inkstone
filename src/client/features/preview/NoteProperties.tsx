import { useDeferredValue, useRef, useState } from 'react';
import { lazy, Suspense } from 'react';
import type { CSSProperties } from 'react';
import { Calendar, ChevronDown, Eye, EyeOff, Hash, ImagePlus, Palette, Plus, Sparkles, Tag, ToggleLeft, Type, X } from 'lucide-react';
import { deleteFrontMatterValue, renameFrontMatterValue, replaceTagInContent, setFrontMatterValue } from '@shared/markdown-utils';
import type { FrontMatterValue } from '@shared/markdown-utils';
import type { MenuItem } from '../../components/overlay';
import { Menu, Tooltip } from '../../components/overlay';
import { commitOnEnter } from '../../components/form';
import type { PropertySettings } from '@shared/types';
import type { ResolvedProperty } from '@shared/property-style';
import { propertyColorCss, propertyPillCss } from '@shared/property-style';
import { cn } from '../../lib/cn';
import { isImeComposing } from '../../lib/ime';
import { t } from '../../lib/i18n';
import {
    PP_COLUMN,
    PP_COUNT,
    PP_HEADER,
    PP_HEADER_BUTTON,
    PP_ICON_ROW,
    PP_KEY,
    PP_KEY_CELL,
    PP_KIND,
    PP_LAYOUT,
    PP_MARKDOWN,
    PP_NOTE,
    PP_NOTE_DANGER,
    PP_OBJECT,
    PP_PILLS,
    PP_PILL,
    PP_PILL_HASH,
    PP_PILL_TEXT,
    PP_PILL_THEME,
    PP_ROW,
    PP_ROW_HIDDEN,
    PP_ROWS,
    PP_SCALAR,
    PP_SHELL,
    PP_SHELL_QUIET,
    PP_SWITCH,
    PP_SWITCH_HIT,
    PP_SWITCH_KNOB,
    PP_SWITCH_KNOB_OFF,
    PP_SWITCH_KNOB_ON,
    PP_SWITCH_OFF,
    PP_SWITCH_ON,
    PP_TITLE,
    PP_VALUE,
    PP_VALUE_INNER,
    propertyRowCount,
} from '../../lib/property-markup';
import { encodeDataValue } from '../../lib/markdown/data-attr';
import { renderInlineProperty } from '../../lib/markdown/renderer';
import { usePropertySettings, usePropertyView } from '../../lib/property-view';
import { requestPropertyDecoration } from '../../lib/property-commands';
import type { PropertyDecorationKind } from '../../lib/property-commands';
import { withName } from '../../lib/property-prefs';
import { useNotes } from '../../store/notes';
import { useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { TagContextMenuAt, type TagMenuRequest } from "@/features/tags/TagContextMenuAt";
import { beginTagDrag, endTagDrag } from "@/features/tags/tagDrag";
import { openTagPageByName, wantsTagPage } from "@/features/tags/tagMutations";
import { buildPillMenu, buildPropertyMenu, type PropertyMenuHandlers } from './property-menus';
import { NoteBanner, NoteCover, NoteIcon } from './PropertyDecorations';
import type { DecorationActions } from './PropertyDecorations';

interface AnchoredMenu {
    items: MenuItem[];
    x: number;
    y: number;
    label: string;
    width?: number;
}

export function NoteProperties({ noteId, onLightbox, readOnly: forcedReadOnly = false }: {
    noteId: string | null;
    onLightbox?: (src: string, alt: string) => void;
    readOnly?: boolean;
}) {
    const [collapsed, setCollapsed] = useState(false);
    const [adding, setAdding] = useState(false);
    const [publishing, setPublishing] = useState(false);
    const [menu, setMenu] = useState<AnchoredMenu | null>(null);
    const decorateRef = useRef<HTMLButtonElement>(null);
    const [decorateOpen, setDecorateOpen] = useState(false);
    const [glyphRequest, setGlyphRequest] = useState<{ property: string; x: number; y: number } | null>(null);
    // Read the live buffer rather than taking the rendered text as a prop: a debounced or
    // cached copy here would silently overwrite whatever was typed in the last few frames.
    const content = useNotes(state => (noteId ? state.contents[noteId] ?? '' : ''));
    const editContent = useNotes(state => state.editContent);
    const settings = usePropertySettings();
    const patchSettings = useSession(state => state.updateSettings);
    const openSearchList = useUi(state => state.openSearchList);
    const role = useSession(state => state.user?.role);
    // The read-only panel can lag a keystroke behind (React schedules the deferred pass at lower
// priority) while `write()` below still builds every edit on the live `content`.
    const view = usePropertyView(useDeferredValue(content));
    const readOnly = view.errors.length > 0 || noteId === null || forcedReadOnly;
    const showPublishRow = role === 'owner' && noteId !== null;
    const published = view.data.isPublished === true || view.data.isPublished === 'true';
    const togglePublished = async () => {
        if (!noteId || publishing || readOnly)
            return;
        setPublishing(true);
        try {
            const { publishNoteToBlog } = await import("@/features/blog/publish");
            await publishNoteToBlog(noteId, !published);
        }
        finally {
            setPublishing(false);
        }
    };
    // One interaction can write several properties (removing a cover drops its shape and position
    // too), and each write has to build on the last instead of on the content this render read —
    // the store only settles between the two, so a second write off `content` would undo the first.
    const draft = useRef({ source: '', text: '' });
    const write = (next: string) => {
        if (noteId && next !== content)
            editContent(noteId, next);
    };
    const setProperty = (name: string, value: string | number | null) => {
        if (!name)
            return;
        if (draft.current.source !== content)
            draft.current = { source: content, text: content };
        const base = draft.current.text;
        const next = value === null ? deleteFrontMatterValue(base, name) : setFrontMatterValue(base, name, value);
        draft.current = { source: content, text: next };
        write(next);
    };
    const isHidden = (name: string) => settings.hidden.some(item => item.toLocaleLowerCase() === name.toLocaleLowerCase());
    const nameForKind = (kind: PropertyDecorationKind): string => {
        if (kind === 'banner')
            return settings.bannerProperty;
        if (kind === 'icon')
            return settings.iconProperty;
        return settings.coverProperties.find(Boolean) ?? '';
    };
    const hideProperty = (name: string) => patchSettings({ properties: { hidden: withName(settings.hidden, name, !isHidden(name)) } });
    const actions: DecorationActions = {
        setProperty,
        hideProperty,
        isHidden,
        pickImage: (_property, kind) => {
            if (noteId)
                requestPropertyDecoration(kind, noteId);
        },
        pickIcon: (property, anchor) => setGlyphRequest({ property, x: anchor.x, y: anchor.y }),
        setSettings: patch => patchSettings({ properties: patch }),
    };
    const handlers: PropertyMenuHandlers = {
        settings,
        patch: patch => patchSettings({ properties: patch }),
        numericProperties: Object.keys(view.data).filter(key => typeof view.data[key] === 'number'),
        onSearch: value => openSearchList(value),
        onRename: () => {},
        onDelete: () => {},
    };
    const rows = view.rows.filter(row => row.key !== 'isPublished');
    const decorateItems: MenuItem[] = [
        { id: 'decorate-cover', label: t('properties.set_cover'), icon: <ImagePlus size={14}/>, onSelect: () => { if (noteId && nameForKind('cover')) requestPropertyDecoration('cover', noteId); } },
        { id: 'decorate-banner', label: t('properties.set_banner'), icon: <ImagePlus size={14}/>, onSelect: () => { if (noteId && nameForKind('banner')) requestPropertyDecoration('banner', noteId); } },
        { id: 'decorate-icon', label: t('properties.set_icon'), icon: <ImagePlus size={14}/>, onSelect: () => { if (noteId && nameForKind('icon')) requestPropertyDecoration('icon', noteId); } },
    ];
    const hiddenCount = rows.filter(row => row.hidden).length;
    const shown = settings.revealHidden ? rows : rows.filter(row => !row.hidden);
    const hideWholeBlock = settings.hideWholeBlockWhenEmpty && shown.length === 0 && !showPublishRow && !readOnly && !adding;
    const headerless = settings.hideHeader;
    const open = !collapsed || headerless;
    return (<section data-note-properties className={cn(PP_SHELL, hideWholeBlock && PP_SHELL_QUIET)}>
      <NoteBanner banner={view.decorations.banner} settings={settings} actions={actions}/>
      {!hideWholeBlock && (<div className={PP_LAYOUT} data-cover-position={view.decorations.cover?.position ?? 'left'}>
          <NoteCover cover={view.decorations.cover} settings={settings} actions={actions} onLightbox={onLightbox}/>
          <div className={PP_COLUMN}>
            {view.decorations.icon && !settings.iconInline && (<div className={PP_ICON_ROW}><NoteIcon icon={view.decorations.icon} settings={settings} actions={actions} inline={false}/></div>)}
            {!headerless && (<header className={PP_HEADER}>
              <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)} className={PP_HEADER_BUTTON}>
                {view.decorations.icon && settings.iconInline && (<NoteIcon icon={view.decorations.icon} settings={settings} actions={actions} inline={true}/>)}
                <ChevronDown size={13} className={cn('shrink-0 transition-transform duration-[var(--dur-fast)]', collapsed && '-rotate-90')}/>
                <span className={PP_TITLE}>{t('markdown.properties')}</span>
                <span className={PP_COUNT}>{propertyRowCount(shown) + (showPublishRow ? 1 : 0)}</span>
              </button>
              {hiddenCount > 0 && (<button type="button" onClick={() => handlers.patch({ revealHidden: !settings.revealHidden })} aria-pressed={settings.revealHidden} className="flex min-w-0 items-center gap-1 rounded px-1.5 py-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]">
                  {settings.revealHidden ? <Eye size={12}/> : <EyeOff size={12}/>}
                  <span className="truncate">{t('properties.hidden_count', { value0: hiddenCount })}</span>
                </button>)}
              {!collapsed && !readOnly && settings.enabled && (<Tooltip label={t('properties.decorate')} side="left">
                  <button ref={decorateRef} type="button" aria-label={t('properties.decorate')} aria-expanded={decorateOpen} onClick={() => setDecorateOpen(value => !value)} className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]">
                    <Sparkles size={13}/>
                  </button>
                </Tooltip>)}
              {!collapsed && !readOnly && !settings.hideAddButton && (<button type="button" onClick={() => setAdding(true)} aria-label={t('properties.add')} className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]">
                  <Plus size={13}/>
                </button>)}
            </header>)}
            {open && (<div className={PP_ROWS}>
                {view.errors.length > 0 && <p className={PP_NOTE_DANGER}>{t('properties.invalid')}</p>}
                {!rows.length && !showPublishRow && !view.errors.length && <p className={PP_NOTE}>{t('properties.empty')}</p>}
                {rows.length > 0 && !shown.length && !showPublishRow && !view.errors.length && <p className={PP_NOTE}>{t('properties.all_hidden')}</p>}
                {showPublishRow && (<div className={PP_ROW} data-blog-publish-row>
                    <span className={PP_KEY_CELL}>
                      <span className={PP_KEY}>{t('notes.is_published_property')}</span>
                    </span>
                    <div className={PP_VALUE}>
                      <button type="button" role="switch" aria-label={t('notes.is_published')} aria-checked={published} disabled={readOnly || publishing} onClick={() => void togglePublished()} className={cn(PP_SWITCH_HIT, publishing && 'opacity-60')}>
                        <span aria-hidden="true" className={cn(PP_SWITCH, published ? PP_SWITCH_ON : PP_SWITCH_OFF)}>
                          <span className={cn(PP_SWITCH_KNOB, published ? PP_SWITCH_KNOB_ON : PP_SWITCH_KNOB_OFF)}/>
                        </span>
                      </button>
                    </div>
                  </div>)}
                {shown.map(row => (<PropertyRow key={row.key} row={row} readOnly={readOnly} settings={settings} handlers={handlers} onOpenMenu={(items, label, event) => setMenu({
                        items,
                        label,
                        x: event.clientX,
                        y: event.clientY,
                        width: 210,
                    })} onValue={(next) => write(setFrontMatterValue(content, row.key, next))} onRename={(to) => write(renameFrontMatterValue(content, row.key, to))} onDelete={() => write(deleteFrontMatterValue(content, row.key))} onTagRemove={(name) => write(replaceTagInContent(content, name, null))} onToggleHidden={() => hideProperty(row.key)}/>))}
                {adding && !readOnly && (<AddPropertyRow used={new Set(rows.map(row => row.key))} onCancel={() => setAdding(false)} onCommit={(key, value) => {
                        setAdding(false);
                        write(setFrontMatterValue(content, key, value));
                    }}/>)}
                {headerless && !readOnly && !settings.hideAddButton && !adding && (<button type="button" onClick={() => setAdding(true)} aria-label={t('properties.add')} className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[length:var(--text-11-5)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)]">
                    <Plus size={12}/>
                    <span>{t('properties.add')}</span>
                  </button>)}
              </div>)}
          </div>
        </div>)}
      {menu && (<Menu anchor={{ x: menu.x, y: menu.y }} open onClose={() => setMenu(null)} items={menu.items} width={menu.width} label={menu.label}/>)}
      <Menu anchor={decorateRef} open={decorateOpen} onClose={() => setDecorateOpen(false)} items={decorateItems} width={200} label={t('properties.decorate')}/>
      <GlyphMenu request={glyphRequest} onClose={() => setGlyphRequest(null)} onPick={(property, glyph) => setProperty(property, glyph)}/>
    </section>);
}

function PropertyRow({ row, readOnly, settings, handlers, onValue, onRename, onDelete, onTagRemove, onToggleHidden, onOpenMenu }: {
    row: ResolvedProperty;
    readOnly: boolean;
    settings: PropertySettings;
    handlers: PropertyMenuHandlers;
    onValue: (next: FrontMatterValue) => void;
    onRename: (to: string) => void;
    onDelete: () => void;
    onTagRemove: (name: string) => void;
    onToggleHidden: () => void;
    onOpenMenu: (items: MenuItem[], label: string, event: { clientX: number; clientY: number }) => void;
}) {
    const [renaming, setRenaming] = useState(false);
    const openRowMenu = (event: { clientX: number; clientY: number }) => onOpenMenu(buildPropertyMenu({
        ...row,
    }, {
        ...handlers,
        onRename: () => setRenaming(true),
        onDelete,
    }), t('properties.menu'), event);
    return (<div className={cn(PP_ROW, 'group/row', row.hidden && PP_ROW_HIDDEN)} data-property-key={row.key} data-property-hidden={row.hidden ? 'true' : undefined} onContextMenu={readOnly ? undefined : event => {
            event.preventDefault();
            event.stopPropagation();
            openRowMenu(event);
        }}>
      <div className={PP_KEY_CELL}>
        <KindGlyph row={row}/>
        {renaming
            ? <InlineInput aria-label={t('properties.rename')} initial={row.key} onCommit={(next) => {
                    setRenaming(false);
                    if (next.trim() && next.trim() !== row.key)
                        onRename(next.trim());
                }} onCancel={() => setRenaming(false)} className="min-w-0 flex-1"/>
            : <button type="button" disabled={readOnly} onClick={() => setRenaming(true)} title={t('properties.rename')} className={cn(PP_KEY, 'hover:bg-[var(--bg-hover)] disabled:hover:bg-transparent')}>
                {row.key}
              </button>}
        {row.hiddenReason && !readOnly && (<Tooltip label={row.hiddenReason === 'empty' ? t('properties.hide_when_empty') : t('properties.unhide')} side="top">
            <button type="button" onClick={onToggleHidden} aria-label={t('properties.unhide')} className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]">
              <Eye size={11}/>
            </button>
          </Tooltip>)}
      </div>
      <div className={PP_VALUE}>
        <ValueArea row={row} readOnly={readOnly} settings={settings} handlers={handlers} onValue={onValue} onTagRemove={onTagRemove} onOpenMenu={onOpenMenu}/>
        {!readOnly && row.kind !== 'object' ? (<button type="button" aria-label={t('properties.delete')} onClick={onDelete} className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] opacity-0 transition-opacity hover:text-[var(--danger)] focus-visible:opacity-100 group-hover/row:opacity-100">
            <X size={11}/>
          </button>) : null}
      </div>
    </div>);
}

function ValueArea({ row, readOnly, settings, handlers, onValue, onTagRemove, onOpenMenu }: {
    row: ResolvedProperty;
    readOnly: boolean;
    settings: PropertySettings;
    handlers: PropertyMenuHandlers;
    onValue: (next: FrontMatterValue) => void;
    onTagRemove: (name: string) => void;
    onOpenMenu: (items: MenuItem[], label: string, event: { clientX: number; clientY: number }) => void;
}) {
    const [editing, setEditing] = useState(false);
    if (row.kind === 'boolean')
        return <BooleanValue row={row} readOnly={readOnly} onValue={onValue}/>;
    if (row.kind === 'tags' || row.kind === 'array')
        return (<TagValues names={row.items.map(item => item.raw)} resolved={row} asTags={row.kind === 'tags'} readOnly={readOnly} handlers={handlers} onRemove={onTagRemove} onAdd={(name) => onValue([...row.items.map(item => item.raw), name])} onOpenMenu={onOpenMenu}/>);
    if (row.kind === 'object')
        return (<span className={PP_OBJECT}>{row.display}</span>);
    if (editing)
        return (<InlineInput aria-label={row.key} initial={row.items[0]?.raw ?? ''} onCommit={(text) => {
                setEditing(false);
                onValue(coerce(row.kind, text));
            }} onCancel={() => setEditing(false)} className="min-w-0 flex-1"/>);
    const progress = row.progress;
    return (<div className={PP_VALUE_INNER}>
        {progress && (<ProgressCell row={row} label={`${row.items[0]?.raw ?? ''} / ${progress.max}`}/>)}
        <ScalarValue row={row} readOnly={readOnly} settings={settings} handlers={handlers} onValue={onValue} onEdit={() => setEditing(true)} onOpenMenu={onOpenMenu}/>
      </div>);
}

function coerce(kind: ResolvedProperty['kind'], text: string): FrontMatterValue {
    const trimmed = text.trim();
    if (kind === 'number') {
        const asNumber = Number(trimmed);
        if (trimmed && Number.isFinite(asNumber))
            return asNumber;
    }
    return trimmed;
}

function BooleanValue({ row, readOnly, onValue }: {
    row: ResolvedProperty;
    readOnly: boolean;
    onValue: (next: FrontMatterValue) => void;
}) {
    const on = Boolean(row.value);
    return (<button type="button" role="switch" aria-label={row.key} aria-checked={on} disabled={readOnly} onClick={() => onValue(!on)} className={PP_SWITCH_HIT}>
        <span aria-hidden="true" className={cn(PP_SWITCH, on ? PP_SWITCH_ON : PP_SWITCH_OFF)}>
          <span className={cn(PP_SWITCH_KNOB, on ? PP_SWITCH_KNOB_ON : PP_SWITCH_KNOB_OFF)}/>
        </span>
      </button>);
}

function ScalarValue({ row, readOnly, settings, handlers, onValue, onEdit, onOpenMenu }: {
    row: ResolvedProperty;
    readOnly: boolean;
    settings: PropertySettings;
    handlers: PropertyMenuHandlers;
    onValue: (next: FrontMatterValue) => void;
    onEdit: () => void;
    onOpenMenu: (items: MenuItem[], label: string, event: { clientX: number; clientY: number }) => void;
}) {
    const openSearchList = useUi(state => state.openSearchList);
    const item = row.items[0];
    const value = item?.raw ?? '';
    const formatted = item && item.display !== item.raw;
    const markdown = row.markdown;
    const style: CSSProperties = {};
    if (item?.pillSlot === 'color' && item.pill)
        style.backgroundColor = propertyPillCss(item.pill);
    else if (item?.pillSlot === 'transparent')
        style.backgroundColor = 'transparent';
    if (item?.textSlot === 'color' && item.textColor)
        style.color = propertyColorCss(item.textColor);
    const options = row.options;
    const onClick = (event: React.MouseEvent) => {
        if (wantsQuickSearch(event, settings.quickSearchKey)) {
            event.preventDefault();
            openSearchList(value);
            return;
        }
        if (options.length) {
            event.preventDefault();
            onOpenMenu(options.map(name => ({
                id: `option-${name}`,
                label: name || t('properties.empty_value'),
                checked: name === value,
                onSelect: () => onValue(name),
            })), t('properties.options_title', { name: row.key }), event);
            return;
        }
        if (!readOnly)
            onEdit();
    };
    return (<>
        {markdown
            ? (<button type="button" data-property-value={value} data-property-format="markdown" disabled={readOnly} onClick={onClick} title={value} className={cn(PP_MARKDOWN, 'hover:bg-[var(--bg-hover)]')} dangerouslySetInnerHTML={{ __html: renderInlineProperty(value, settings.enabled) }}/>)
            : (<button type="button" data-property-value={value} data-property-format={formatted ? 'template' : undefined} disabled={readOnly} onClick={onClick} title={formatted ? value : undefined} style={style} className={cn(PP_SCALAR, 'hover:bg-[var(--bg-hover)] disabled:hover:bg-transparent')}>
                {item?.display || t('properties.empty_value')}
              </button>)}
        {!readOnly && value && (<Tooltip label={t('properties.pill_color')} side="top">
            <button type="button" aria-label={t('properties.pill_color')} onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    onOpenMenu(buildPillMenu(row.key, value, handlers), t('properties.menu'), event);
                }} className="flex size-5 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] opacity-0 transition-opacity hover:text-[var(--text-secondary)] focus-visible:opacity-100 group-hover/row:opacity-100">
                <Palette size={11}/>
              </button>
        </Tooltip>)}
      </>);
}

function wantsQuickSearch(event: React.MouseEvent, key: PropertySettings['quickSearchKey']): boolean {
    if (key === 'off')
        return false;
    const only = (wanted: boolean, others: boolean) => wanted && !others;
    if (key === 'ctrl')
        return only(event.ctrlKey || event.metaKey, event.altKey);
    if (key === 'alt')
        return only(event.altKey, event.ctrlKey || event.metaKey);
    return only(event.metaKey, event.ctrlKey);
}

function ProgressCell({ row, label }: {
    row: ResolvedProperty;
    label: string;
}) {
    const progress = row.progress;
    if (!progress)
        return null;
    if (progress.variant === 'circle')
        return (<span className="pp-progress-circle" role="img" aria-label={`${label} · ${progress.percent}%`} style={{ '--pp-percent': `${progress.percent}%` } as CSSProperties}/>);
    return (<progress className="pp-progress" max={progress.max} value={progress.value} aria-label={`${label} · ${progress.percent}%`} title={`${progress.percent}%`}/>);
}

function TagValues({ names, resolved, asTags, readOnly, handlers, onRemove, onAdd, onOpenMenu }: {
    names: string[];
    resolved: ResolvedProperty;
    asTags: boolean;
    readOnly: boolean;
    handlers: PropertyMenuHandlers;
    onRemove: (name: string) => void;
    onAdd: (name: string) => void;
    onOpenMenu: (items: MenuItem[], label: string, event: { clientX: number; clientY: number }) => void;
}) {
    const [adding, setAdding] = useState(false);
    const [tagMenu, setTagMenu] = useState<TagMenuRequest | null>(null);
    const openView = useUi(state => state.openView);
    const pills = (<span className={PP_PILLS}>
      {resolved.items.map((item, index) => {
        const name = names[index] ?? item.raw;
        const background = item.pillSlot === 'color' && item.pill ? propertyPillCss(item.pill) : item.pillSlot === 'transparent' ? 'transparent' : null;
        const color = item.textSlot === 'color' && item.textColor ? propertyColorCss(item.textColor) : null;
        return (<span key={`${name}-${index}`} className={PP_PILL} style={background ? { backgroundColor: background } : undefined}>
            {asTags
              ? (<button type="button" draggable onDragStart={(event) => beginTagDrag(name, event.dataTransfer)} onDragEnd={endTagDrag} data-tag={encodeDataValue(name)} data-property-pill-value={name} onClick={(event) => {
                        if (wantsTagPage(event)) {
                            void openTagPageByName(name);
                            return;
                        }
                        openView('tag', { tag: name });
                    }} title={t('tags.drag_hint')} onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setTagMenu({ name, x: event.clientX, y: event.clientY });
                    }} className={cn(PP_PILL_TEXT, 'hover:underline', !background && PP_PILL_THEME)}>
                    <span className={PP_PILL_HASH}>#</span>
                    <span style={color ? { color } : undefined}>{name}</span>
                  </button>)
              : (<span className={cn(PP_PILL_TEXT, !background && PP_PILL_THEME)} style={color ? { color } : undefined}>{item.display}</span>)}
            {!readOnly && asTags && (<button type="button" aria-label={t('properties.remove_tag_value0', { value0: name })} onClick={() => onRemove(name)} className="flex size-6 shrink-0 items-center justify-center text-[var(--text-quaternary)] hover:text-[var(--danger)]">
                <X size={10}/>
              </button>)}
            {!readOnly && (<button type="button" aria-label={t('properties.pill_color')} onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenMenu(buildPillMenu(resolved.key, name, handlers), t('properties.menu'), event);
                    }} className="flex size-5 items-center justify-center text-[var(--text-quaternary)] hover:text-[var(--text-secondary)]">
                <Palette size={10}/>
              </button>)}
          </span>);
      })}
      {!readOnly && (adding
            ? (<InlineInput aria-label={t('tags.new_placeholder')} initial="" placeholder={t('tags.new_placeholder')} onCommit={(text) => {
                    setAdding(false);
                    const name = text.trim().replace(/^#/, '');
                    if (name && !names.includes(name))
                        onAdd(name);
                }} onCancel={() => setAdding(false)} className="w-24"/>)
            : (<Tooltip label={t('tags.new')} side="top">
                <button type="button" onClick={() => setAdding(true)} className="flex items-center gap-0.5 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[length:var(--text-11-5)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]">
                  <Plus size={10}/>{t('properties.add_tag')}
                </button>
              </Tooltip>))}
    </span>);
    if (!asTags)
        return pills;
    return (<>
      {pills}
      <TagContextMenuAt request={tagMenu} onClose={() => setTagMenu(null)}/>
    </>);
}

function AddPropertyRow({ used, onCommit, onCancel }: {
    used: ReadonlySet<string>;
    onCommit: (key: string, value: FrontMatterValue) => void;
    onCancel: () => void;
}) {
    const [key, setKey] = useState('');
    return (<div className="flex items-center gap-2 px-2.5 py-1.5">
      <Plus size={12} className="shrink-0 text-[var(--text-quaternary)]"/>
      <input autoFocus aria-label={t('properties.new_key')} value={key} placeholder={t('properties.new_key')} onChange={event => setKey(event.target.value)} onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === 'Escape')
                onCancel();
            event.stopPropagation();
        }} className="min-w-0 flex-1 rounded-[var(--r-xs)] border border-[var(--accent)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[length:var(--text-12)] outline-none"/>
      <InlineInput aria-label={t('properties.new_value')} initial="" placeholder={t('properties.new_value')} onCommit={(text) => {
            const name = key.trim();
            const value = text.trim();
            if (name && !used.has(name) && value)
                onCommit(name, value);
            else
                onCancel();
        }} onCancel={onCancel} className="min-w-0 flex-1"/>
    </div>);
}

function InlineInput({ 'aria-label': ariaLabel, initial, placeholder, className, onCommit, onCancel }: {
    'aria-label': string;
    initial: string;
    placeholder?: string;
    className?: string;
    onCommit: (value: string) => void;
    onCancel: () => void;
}) {
    const [value, setValue] = useState(initial);
    const done = useRef(false);
    const commit = () => {
        if (done.current)
            return;
        done.current = true;
        onCommit(value);
    };
    return (<input aria-label={ariaLabel} autoFocus defaultValue={value} placeholder={placeholder} onChange={event => setValue(event.target.value)} onBlur={commit} onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            commitOnEnter(event, commit);
            if (event.key === 'Escape') {
                done.current = true;
                onCancel();
            }
            event.stopPropagation();
        }} className={cn('rounded-[var(--r-xs)] border border-[var(--accent)] bg-[var(--bg-surface)] px-1 py-0.5 text-[length:var(--text-12)] text-[var(--text-primary)] outline-none', className)}/>);
}

function KindGlyph({ row }: {
    row: ResolvedProperty;
}) {
    const Icon = row.kind === 'boolean' ? ToggleLeft : row.kind === 'tags' || row.kind === 'array' ? Tag : row.kind === 'number' ? Hash : row.dateShape ? Calendar : Type;
    return <span aria-hidden="true" className={PP_KIND}><Icon size={12} strokeWidth={1.75}/></span>;
}

function GlyphMenu({ request, onClose, onPick }: {
    request: { property: string; x: number; y: number } | null;
    onClose: () => void;
    onPick: (property: string, glyph: string) => void;
}) {
    if (!request)
        return null;
    const panel = (<Suspense fallback={<div className="p-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t('properties.icon_loading')}</div>}>
        <EmojiPickerPanel onPick={(glyph) => {
            onPick(request.property, glyph);
            onClose();
        }}/>
      </Suspense>);
    return (<Menu anchor={{ x: request.x, y: request.y }} open onClose={onClose} items={[]} width={340} label={t('properties.icon_glyph')} headerHeight={360} header={panel}/>);
}

const EmojiPickerPanel = lazy(() => import('./property-glyph-panel'));
