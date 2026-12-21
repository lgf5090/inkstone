/** 菜单、子菜单、右键菜单与嵌套菜单面板组件。 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, Search, X } from 'lucide-react'
import { cn } from '../lib/cn'
import { fuzzyMatch } from '../lib/fuzzy'
import { Z_INDEX } from '../lib/z-index'
import { useFilterInput } from './FilterInput'
import { IconButton, Kbd } from './primitives'
import { FIELD_BASE } from './form'
import { t } from '../lib/i18n'
import { getVisibleViewport } from '../lib/viewport'
import { isImeComposing } from '../lib/ime'
import { usePinyinVersion } from '../lib/pinyin'
import { OverlayPortalContext, caretBeforePanel, returnCaret, useClickOutside, useEscape, useLayerRegistration } from './overlay-hooks'
import { Tooltip } from './overlay-tooltip'
export interface MenuSubmenuContext {
    closeMenu: () => void;
}

export interface MenuItem {
    id: string;
    label: string;
    icon?: ReactNode;
    combo?: string;
    tone?: 'default' | 'danger';
    disabled?: boolean;
    /** Why a disabled row is disabled: shown on hover instead of silently vanishing the action. */
    reason?: string;
    checked?: boolean;
    onSelect?: () => void;
    href?: string;
    separatorBefore?: boolean;
    submenu?: ReactNode | ((context: MenuSubmenuContext) => ReactNode);
    /**
     * The rows behind this one, given to the search box as data even when the submenu itself is a
     * hand-written panel. A caller that builds a submenu out of `MenuItem[]` already has the list;
     * without this the search would only ever match what the top level shows.
     */
    subItems?: MenuItem[];
}

/** A row the search box may offer that is not in the list — the header's own buttons. */
export interface MenuSearchAction {
    id: string;
    label: string;
    icon?: ReactNode;
    combo?: string;
    disabled?: boolean;
    onSelect?: () => void;
}

/**
 * What a query matches: the row itself, anything behind it, or a header action that says the same
 * thing as a button. A promoted child is re-labelled `parent > child` and every match loses its
 * separator, because a filtered list is no longer the grouping the unfiltered one was arranged into.
 */
export function filterMenuItems(items: MenuItem[], query: string, actions: MenuSearchAction[] = []): MenuItem[] {
    const needle = query.trim();
    if (!needle)
        return items;
    const matches = (label: string) => labelMatches(label, needle);
    const out: MenuItem[] = [];
    for (const action of actions) {
        if (action.disabled || !matches(action.label))
            continue;
        out.push({ id: `action-${action.id}`, label: action.label, icon: action.icon, combo: action.combo, onSelect: action.onSelect });
    }
    for (const item of items) {
        const parentMatches = matches(item.label);
        if (parentMatches)
            out.push({ ...item, separatorBefore: false });
        // A row that matched on its own name is one hover away from its children; promoting them too
        // would turn a search for the parent into the parent's whole list, the opposite of filtering.
        if (parentMatches)
            continue;
        for (const sub of item.subItems ?? []) {
            if (!matches(sub.label) && !matches(`${item.label} › ${sub.label}`))
                continue;
            out.push({
                ...sub,
                id: `${item.id}:${sub.id}`,
                label: `${item.label} › ${sub.label}`,
                icon: sub.icon ?? item.icon,
                separatorBefore: false,
            });
        }
    }
    return out;
}

/** Substring and fuzzy come from the palette's matcher; initials cover a two-word English label. */
export function labelMatches(label: string, query: string): boolean {
    if (fuzzyMatch(label, query))
        return true;
    const words = label
        .split(/[\s_\-›>/\\|()\uFF08\uFF09\u3001]+/)
        .filter((word) => word.length > 0);
    if (words.length < 2)
        return false;
    const initials = words.map((word) => word[0]!).join('').toLowerCase();
    const needle = query.toLowerCase();
    return needle.length > 1 && (initials.startsWith(needle) || initials.includes(needle));
}

export interface OpenSubmenu {
    id: string;
    rect: DOMRect;
    focus: boolean;
}

export const SUBMENU_VIEWPORT_MARGIN = 8;

export const SUBMENU_GAP = 2;

/** How far below a panel its own chrome may be nested before the scan gives up. */
export const OPAQUE_FILL_SCAN_LIMIT = 48;

/** `rgb()`/`oklab()` with no alpha channel is opaque; an explicit channel has to reach 1. */
export function isOpaqueBackgroundColor(color: string): boolean {
    if (color === 'transparent' || color === 'none' || color === '')
        return false;
    const alpha = alphaChannel(color);
    return alpha === null ? true : alpha >= 1;
}

/** The alpha a computed color declares, or null when it declares none. Percentages are fractions. */
export function alphaChannel(color: string): number | null {
    const tokens = color.match(/[\d.]+%?/g);
    if (!tokens)
        return null;
    const last = tokens[tokens.length - 1];
    const percent = last.endsWith('%');
    const value = Number(percent ? last.slice(0, -1) : last);
    if (!Number.isFinite(value))
        return null;
    const alpha = percent ? value / 100 : value;
    return color.includes('/') || tokens.length === 4 ? alpha : null;
}

/**
 * Whether some element of this subtree paints a solid background across the whole box. A floating
 * panel is only readable when it does — and because the chrome can sit on the panel itself or on a
 * wrapper one or two levels in, checking one node's own style is not enough.
 */
export function paintsOpaqueFill(panel: HTMLElement): boolean {
    const box = panel.getBoundingClientRect();
    // An empty panel has nothing to hide behind, so there is nothing to warn about.
    if (box.width < 1 || box.height < 1)
        return true;
    const candidates: HTMLElement[] = [panel, ...Array.from(panel.querySelectorAll<HTMLElement>('*')).slice(0, OPAQUE_FILL_SCAN_LIMIT)];
    return candidates.some((node) => {
        if (!isOpaqueBackgroundColor(getComputedStyle(node).backgroundColor))
            return false;
        const fill = node.getBoundingClientRect();
        return fill.left <= box.left + 1 && fill.top <= box.top + 1 && fill.right >= box.right - 1 && fill.bottom >= box.bottom - 1;
    });
}

/**
 * How far a submenu flyout rides above the menu that opened it. A caller that raises the menu raises
 * its flyout with it, so the gap between the two tiers is the only number here — and it is the scale's
 * own gap (`--z-submenu` minus `--z-pop`), not a fifth picked beside it.
 */
export const SUBMENU_TIER_STEP = Z_INDEX.submenu - Z_INDEX.pop;

export function Menu({ anchor, open, onClose, items, align = 'start', width = 208, zIndex = Z_INDEX.pop, label = t("overlay.menu"), panelId, className, container, header, headerHeight = 44, searchable = false, searchPlaceholder = t('overlay.search_menu'), searchActions, }: {
    anchor: RefObject<HTMLElement | null> | {
        x: number;
        y: number;
    };
    open: boolean;
    onClose: () => void;
    items: MenuItem[];
    align?: 'start' | 'end';
    width?: number;
    zIndex?: number;
    label?: string;
    /** The id a caller already points its trigger's `aria-controls` at. */
    panelId?: string;
    className?: string;
    /**
     * Where the panel is portalled to. It stays `document.body` unless a surface that owns the screen
     * asks otherwise: a menu left on the body sits outside the dialog that traps the tab order and
     * inerted everything behind it, so the rows are reachable by neither the trap nor the escape route.
     */
    container?: HTMLElement | null;
    /** Pinned above the rows: the quick-action strip a context menu opens with. */
    header?: ReactNode;
    /**
     * How tall {@link header} actually is. The panel is placed before it is measured, so a header the
     * row arithmetic cannot see — a colour grid, say — has to state its own height or the menu will
     * open believing it is 44px and never flip up out of the way of the viewport edge.
     */
    headerHeight?: number;
    /** Shows the filter box and narrows the list to what the query matches. */
    searchable?: boolean;
    searchPlaceholder?: string;
    /** The header's buttons, offered to the filter box as rows of their own. */
    searchActions?: MenuSearchAction[];
}) {
    const menuRef = useRef<HTMLDivElement>(null);
    const submenuRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLDivElement>(null);
    const overlayContainer = useContext(OverlayPortalContext);
    const portalContainer = container === undefined ? overlayContainer : container;
    const portalTarget = portalContainer ?? document.body;
    const [query, setQuery] = useState('');
    const [position, setPosition] = useState<{
        top: number;
        left: number;
        origin: string;
    }>({
        top: 0,
        left: 0,
        origin: 'top left',
    });
    const [cursor, setCursor] = useState(0);
    const [viewportRevision, setViewportRevision] = useState(0);
    const [submenu, setSubmenu] = useState<OpenSubmenu | null>(null);
    const [submenuPosition, setSubmenuPosition] = useState<{
        top: number;
        left: number;
    } | null>(null);
    const anchorRef = 'current' in anchor ? anchor : null;
    const point = 'current' in anchor ? null : anchor;
    const menuWidth = Math.min(width, Math.max(0, innerWidth - 16));
    const pinyinVersion = usePinyinVersion()
    const visibleItems = useMemo(() => (searchable ? filterMenuItems(items, query, searchActions) : items), [searchable, items, query, searchActions, pinyinVersion]);
    const submenuIndex = submenu ? visibleItems.findIndex((item) => item.id === submenu.id) : -1;
    const submenuItem = submenuIndex >= 0 ? visibleItems[submenuIndex] : undefined;
    useEffect(() => {
        if (open && searchable)
            setQuery('');
    }, [open, searchable]);
    useEffect(() => {
        if (!searchable)
            return;
        setCursor(visibleItems.findIndex((item) => !item.disabled));
    }, [searchable, query, visibleItems]);
    useLayoutEffect(() => {
        if (!open)
            return;
        const margin = 8;
        const itemHeight = innerWidth < 768 ? 40 : 30;
        const headHeight = (header ? headerHeight : 0) + (searchable ? 40 : 0);
        const height = Math.min(visibleItems.length * itemHeight + 12 + headHeight, 420);
        let top: number;
        let left: number;
        if (point) {
            top = point.y;
            left = point.x;
        }
        else {
            const rect = anchorRef?.current?.getBoundingClientRect();
            if (!rect) {
                // Without a measured anchor the panel keeps its initial 0,0 and opens in the corner of
                // the screen, which reads as a broken control rather than a missing one. Naming it here
                // is what makes a browser probe that checks for console noise catch the mistake.
                if (anchorRef)
                    console.warn('[inkstone] A menu opened without an attached anchor; it cannot be placed near its trigger.');
                return;
            }
            top = rect.bottom + 5;
            left = align === 'end' ? rect.right - menuWidth : rect.left;
        }
        const viewport = getVisibleViewport();
        const flipUp = top + height > viewport.bottom - margin;
        if (flipUp)
            top = Math.max(viewport.top + margin, (point ? point.y : (anchorRef?.current?.getBoundingClientRect().top ?? top)) - height - 5);
        left = Math.min(Math.max(viewport.left + margin, left), viewport.right - menuWidth - margin);
        setPosition({ top, left, origin: `${flipUp ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}` });
        setCursor(visibleItems.findIndex((i) => !i.disabled));
    }, [open, visibleItems, align, menuWidth, anchorRef, point, header, headerHeight, searchable, viewportRevision]);
    useEffect(() => {
        if (!open)
            return;
        const reposition = () => setViewportRevision((value) => value + 1);
        window.addEventListener('resize', reposition);
        window.addEventListener('orientationchange', reposition);
        window.visualViewport?.addEventListener('resize', reposition);
        return () => {
            window.removeEventListener('resize', reposition);
            window.removeEventListener('orientationchange', reposition);
            window.visualViewport?.removeEventListener('resize', reposition);
        };
    }, [open]);
    useEffect(() => {
        if (!open)
            setSubmenu(null);
    }, [open]);
    useLayoutEffect(() => {
        if (!submenu) {
            setSubmenuPosition(null);
            return;
        }
        const panel = submenuRef.current;
        if (!panel)
            return;
        const box = panel.getBoundingClientRect();
        const viewport = getVisibleViewport();
        const menuLeft = menuRef.current?.getBoundingClientRect().left ?? submenu.rect.left;
        let left = submenu.rect.right + SUBMENU_GAP;
        if (left + box.width > viewport.right - SUBMENU_VIEWPORT_MARGIN)
            left = menuLeft - box.width - SUBMENU_GAP;
        if (left < viewport.left + SUBMENU_VIEWPORT_MARGIN)
            left = Math.max(viewport.left + SUBMENU_VIEWPORT_MARGIN, viewport.right - SUBMENU_VIEWPORT_MARGIN - box.width);
        const maxTop = Math.max(viewport.top + SUBMENU_VIEWPORT_MARGIN, viewport.bottom - SUBMENU_VIEWPORT_MARGIN - box.height);
        setSubmenuPosition({
            top: Math.min(Math.max(viewport.top + SUBMENU_VIEWPORT_MARGIN, submenu.rect.top - 4), maxTop),
            left,
        });
        // A submenu's own wrapper carries no paint by design: the panel it hosts is what makes the rows
        // readable. A caller that writes its rows bare therefore renders text floating over whatever is
        // behind the menu, which is invisible to a test that only counts the rows.
        if (!paintsOpaqueFill(panel))
            console.warn('[inkstone] A submenu panel paints no opaque background; its rows will float over the page behind them.');
    }, [submenu, portalTarget]);
    useEffect(() => {
        if (!submenu?.focus)
            return;
        const panel = submenuRef.current;
        const first = panel?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
        (first ?? panel)?.focus({ preventScroll: true });
    }, [submenu, portalTarget]);
    useEscape(open, () => {
        if (submenu) {
            setSubmenu(null);
            return;
        }
        onClose();
    });
    useClickOutside(anchorRef ? [menuRef, submenuRef, anchorRef] : [menuRef, submenuRef], open, onClose);
    useEffect(() => {
        if (!open)
            return;
        const caret = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previousFocus = caretBeforePanel(caret, menuRef.current);
        return () => {
            returnCaret(previousFocus);
        };
    }, [open]);
    useEffect(() => {
        if (!open)
            return;
        if (cursor < 0) {
            menuRef.current?.focus({ preventScroll: true });
            return;
        }
        if (submenu?.focus)
            return;
        // The filter box owns the caret while the query is being typed; stealing it for a row would
        // send every following keystroke to the menu instead of the field.
        if (searchRef.current?.contains(document.activeElement))
            return;
        menuRef.current
            ?.querySelector<HTMLElement>(`[data-menu-index="${cursor}"]`)
            ?.focus({ preventScroll: true });
    }, [open, cursor, submenu, searchable, portalTarget]);
    useEffect(() => {
        if (open && searchable)
            searchRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    }, [open, searchable, portalTarget]);
    // The menu's own keys. Arrows and Enter walk the list, so they are asked for before the shared
    // filter contract makes its decision; a non-empty box leaves Escape to that contract, which takes
    // the text back out. An empty box closes the menu itself, because the field marks itself
    // `data-owns-escape` — the overlay layers stand aside, so this box is the only thing that can
    // dismiss the menu — and a key this handler answers is marked handled so the contract stands down.
    const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
        if (event.key === 'Escape') {
            if (query)
                return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const first = visibleItems.findIndex((item) => !item.disabled);
            if (first < 0)
                return;
            setCursor(first);
            menuRef.current
                ?.querySelector<HTMLElement>(`[data-menu-index="${first}"]`)
                ?.focus({ preventScroll: true });
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const item = cursor >= 0 ? visibleItems[cursor] : undefined;
            if (!item || item.disabled)
                return;
            if (item.submenu) {
                openSubmenuFor(cursor, true);
                return;
            }
            item.onSelect?.();
            onClose();
        }
    };
    // Escape's two-step, the blur, the swallow that keeps a shortcut from firing mid-word and the
    // invalid-pattern ARIA are the same contract every other filter box answers to; only the chrome is
    // the menu's own, which is why this takes the hook rather than the `FilterInput` component.
    useLayerRegistration(open);
    const { field: searchField } = useFilterInput({
        value: query,
        onClear: () => setQuery(''),
        escapeWhenEmpty: 'release',
        onKeyDown: onSearchKeyDown,
    });
    const reanchorSubmenu = () => {
        if (!submenu || submenuIndex < 0)
            return;
        const row = menuRef.current?.querySelector<HTMLElement>(`[data-menu-index="${submenuIndex}"]`);
        if (row)
            setSubmenu((current) => current ? { ...current, rect: row.getBoundingClientRect() } : current);
    };
    const openSubmenuFor = (index: number, focus: boolean) => {
        const row = menuRef.current?.querySelector<HTMLElement>(`[data-menu-index="${index}"]`);
        const item = visibleItems[index];
        if (!row || !item?.submenu)
            return;
        setSubmenu((current) => current?.id === item.id && current.focus === focus
            ? current
            : { id: item.id, rect: row.getBoundingClientRect(), focus });
    };
    const moveCursor = (step: number) => {
        let next = cursor;
        for (let i = 0; i < visibleItems.length; i++) {
            next = (next + step + visibleItems.length) % visibleItems.length;
            if (!visibleItems[next]?.disabled)
                break;
        }
        setCursor(next);
        if (visibleItems[next]?.submenu)
            openSubmenuFor(next, submenu !== null);
        else
            setSubmenu(null);
    };
    useEffect(() => {
        if (!open)
            return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || isImeComposing(event) || event.ctrlKey || event.metaKey || event.altKey || (event.shiftKey && event.key !== 'Tab'))
                return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (event.key === 'Tab') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
                queueMicrotask(() => anchorRef?.current?.focus({ preventScroll: true }));
                return;
            }
            // The filter field handles its own keys; a Space typed there is a character, not a press.
            if (target && searchRef.current?.contains(target))
                return;
            const insideSubmenu = Boolean(target && submenuRef.current?.contains(target));
            if (insideSubmenu) {
                const editable = target?.closest('input, textarea, [contenteditable="true"]');
                if (editable || event.key !== 'ArrowLeft')
                    return;
                event.preventDefault();
                setSubmenu(null);
                menuRef.current
                    ?.querySelector<HTMLElement>(`[data-menu-index="${cursor}"]`)
                    ?.focus({ preventScroll: true });
                return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                moveCursor(event.key === 'ArrowDown' ? 1 : -1);
            }
            else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                const indexes = visibleItems
                    .map((item, index) => item.disabled ? -1 : index)
                    .filter((index) => index >= 0);
                const next = event.key === 'Home' ? (indexes[0] ?? -1) : (indexes[indexes.length - 1] ?? -1);
                setCursor(next);
                if (visibleItems[next]?.submenu)
                    openSubmenuFor(next, submenu !== null);
                else
                    setSubmenu(null);
            }
            else if (event.key === 'ArrowRight') {
                const item = visibleItems[cursor];
                if (!item?.submenu)
                    return;
                event.preventDefault();
                openSubmenuFor(cursor, true);
            }
            else if (event.key === 'ArrowLeft') {
                if (!submenu)
                    return;
                event.preventDefault();
                setSubmenu(null);
            }
            else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                const item = visibleItems[cursor];
                if (!item || item.disabled)
                    return;
                if (item.submenu) {
                    openSubmenuFor(cursor, true);
                    return;
                }
                item.onSelect?.();
                onClose();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open, visibleItems, cursor, submenu, onClose]);
    if (!open)
        return null;
    return (<>{createPortal(<div ref={menuRef} {...(panelId ? { id: panelId } : {})} role="menu" aria-label={label} tabIndex={-1} className={cn('anim-pop fixed flex max-h-[420px] flex-col rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-pop)] outline-none', className)} style={{ top: position.top, left: position.left, width: menuWidth, transformOrigin: position.origin, zIndex }}>
      {header && <div className="shrink-0">{header}</div>}
      {searchable && (<div ref={searchRef} className="relative shrink-0 pb-1">
          <Search size={13} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[var(--text-quaternary)]"/>
          <input type="search" role="searchbox" data-owns-escape aria-label={searchPlaceholder} value={query} placeholder={searchPlaceholder} onChange={(event) => setQuery(event.target.value)} {...searchField} className={`${FIELD_BASE} h-8 w-full rounded-[var(--r-sm)] bg-transparent pr-7 pl-7 text-[length:var(--text-12-5)]`} autoComplete="off" spellCheck={false}/>
          {query && (<IconButton label={t('overlay.clear_search')} size="sm" className="absolute top-1/2 right-0.5 -translate-y-1/2" onClick={() => {
                setQuery('');
                searchRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
            }}>
              <X size={12}/>
            </IconButton>)}
        </div>)}
      <div className="min-h-0 flex-1 overflow-y-auto" onScroll={reanchorSubmenu}>
        {visibleItems.map((item, index) => {
          const enter = () => {
                if (item.disabled)
                    return;
                setCursor(index);
                if (item.submenu)
                    openSubmenuFor(index, false);
                else
                    setSubmenu(null);
            };
          const activate = () => {
                if (item.submenu) {
                    openSubmenuFor(index, true);
                    return;
                }
                item.onSelect?.();
                onClose();
            };
          const rowClass = cn('flex h-10 w-full items-center gap-2.5 rounded-[var(--r-sm)] px-2 text-left text-[length:var(--text-12-5)] md:h-[30px]', 'transition-colors duration-[80ms] disabled:opacity-40', item.reason ? undefined : 'disabled:pointer-events-none', index === cursor ? 'bg-[var(--bg-hover)]' : '', item.tone === 'danger'
                ? 'text-[var(--danger)]'
                : index === cursor
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]', item.disabled ? 'pointer-events-none opacity-40' : undefined);
          const content = (<>
            {item.icon && (<span className="flex size-4 shrink-0 items-center justify-center opacity-85">
                {item.icon}
              </span>)}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.checked && <Check size={13} aria-hidden="true" className="shrink-0 text-[var(--accent)]"/>}
            {item.submenu && <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]"/>}
            {item.combo && <Kbd combo={item.combo}/>}
          </>);
          const row = item.href && !item.submenu ? (<a role="menuitem" href={item.href} target="_blank" rel="noopener noreferrer" aria-disabled={item.disabled || undefined} tabIndex={index === cursor ? 0 : -1} data-menu-index={index} onMouseEnter={enter} onClick={(event) => {
                if (item.disabled) {
                    event.preventDefault();
                    return;
                }
                item.onSelect?.();
                onClose();
            }} className={rowClass}>
            {content}
          </a>) : (<button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked === undefined ? undefined : item.checked} aria-haspopup={item.submenu ? 'menu' : undefined} aria-expanded={item.submenu ? submenu?.id === item.id : undefined} tabIndex={index === cursor ? 0 : -1} data-menu-index={index} disabled={item.disabled} onMouseEnter={enter} onClick={activate} className={rowClass}>
            {content}
          </button>);
          return (<div key={item.id}>
            {item.separatorBefore && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]"/>}
            {item.reason ? <Tooltip label={item.reason} side="left">{row}</Tooltip> : row}
          </div>);
        })}
      </div>
    </div>, portalTarget)}
      {submenuItem?.submenu && createPortal(<div ref={submenuRef} role="group" aria-label={submenuItem.label} tabIndex={-1} className="anim-pop fixed outline-none" style={{
        top: submenuPosition?.top ?? 0,
        left: submenuPosition?.left ?? 0,
        visibility: submenuPosition ? 'visible' : 'hidden',
        zIndex: zIndex + SUBMENU_TIER_STEP,
      }}>
          {typeof submenuItem.submenu === 'function'
            ? submenuItem.submenu({ closeMenu: onClose })
            : submenuItem.submenu}
        </div>, portalTarget)}
    </>);
}

export function MenuSubmenuList({ label, items, width = 178, zIndex = Z_INDEX.submenu }: {
    label: string;
    items: MenuItem[];
    width?: number;
    zIndex?: number;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const rows = (scope: ParentNode) => [...scope.querySelectorAll<HTMLButtonElement>('button[data-submenu-row]:not([disabled])')];
    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')
            return;
        const list = rows(event.currentTarget);
        if (list.length === 0)
            return;
        event.preventDefault();
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
        list[next]?.focus({ preventScroll: true });
    };
    useEffect(() => {
        const panel = ref.current?.parentElement;
        if (panel && document.activeElement === panel)
            rows(ref.current!)[0]?.focus({ preventScroll: true });
    }, []);
    return (<div ref={ref} role="group" aria-label={label} onKeyDown={onKeyDown} className="rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-pop)] outline-none" style={{
        width,
        zIndex,
    }}>
      {items.map((item) => (<div key={item.id}>
          {item.separatorBefore && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]"/>}
          {(() => {
            const row = (<button type="button" data-submenu-row disabled={item.disabled} onClick={item.onSelect} className={cn('flex h-10 w-full items-center gap-2.5 rounded-[var(--r-sm)] px-2 text-left text-[length:var(--text-12-5)] transition-colors duration-[80ms] md:h-[30px]', !item.reason && 'disabled:pointer-events-none', 'disabled:opacity-40', item.tone === 'danger'
                  ? 'text-[var(--danger)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]')}>
              {item.icon && (<span className="flex size-4 shrink-0 items-center justify-center opacity-85">
                  {item.icon}
                </span>)}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.checked && <Check size={13} aria-hidden="true" className="shrink-0 text-[var(--accent)]"/>}
              {item.combo && <Kbd combo={item.combo}/>}
            </button>);
            // A disabled row that carries a reason stays hoverable: the span is what the tooltip listens
            // to, so the explanation arrives even though the button itself refuses the press.
            return item.reason ? <Tooltip label={item.reason} side="right"><span className="block">{row}</span></Tooltip> : row;
          })()}
        </div>))}
    </div>);
}

export function useContextMenu() {
    const [point, setPoint] = useState<{
        x: number;
        y: number;
    } | null>(null);
    return {
        point,
        close: () => setPoint(null),
        /** Open at a point nobody right-clicked to reach — a long press has no event worth keeping. */
        openAt: (at: { x: number; y: number }) => setPoint(at),
        onContextMenu: (event: React.MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            setPoint({ x: event.clientX, y: event.clientY });
        },
    };
}

/** The gap a nested panel leaves beside the row that opened it. */
export const NESTED_GAP = 2;

/** What a panel keeps clear of the viewport's edges. */
export const NESTED_MARGIN = 8;

/** A row that opens a panel steps into it on these keys, rather than only opening it. */
export const STEP_IN_KEYS = ['Enter', ' ', 'ArrowRight'];

/** The keys that move the focus along one list, and the ends they jump to. */
export const STEP_KEYS: Record<string, 1 | -1 | 'first' | 'last'> = {
    ArrowDown: 1,
    ArrowUp: -1,
    Home: 'first',
    End: 'last',
};

export interface OpenRow {
    id: string;
    focus: boolean;
}

/**
 * A submenu written as data rather than as markup, so a caller that already has a `MenuItem[]` —
 * the board's overflow menu, its batch bar — hands the same list to `Menu` at any depth.
 */
export function submenuFor(items: MenuItem[], width = 180) {
    return ({ closeMenu }: { closeMenu: () => void }) => (<SubmenuList items={items} closeMenu={closeMenu} width={width}/>);
}

/**
 * The content of a submenu — and of the panel a row inside it opens: one component renders both, so
 * a menu nests as deep as its items do.
 *
 * A nested panel is placed beside its row but stays inside this list's own DOM subtree.
 * `position: fixed` is what gets it clear of the list's scroll box; being a descendant is what keeps
 * the `Menu` that owns this submenu from reading a press inside it as a press outside — that
 * mousedown lands before the row's own click, so a portaled panel would dismiss the menu with the
 * row's action never run.
 */
export function SubmenuList({ items, closeMenu, width = 180, label = t('overlay.submenu'), }: {
    items: MenuItem[];
    closeMenu: () => void;
    width?: number;
    /** The panel's accessible name; a nested panel is named after the row that opened it. */
    label?: string;
}) {
    const [openRow, setOpenRow] = useState<OpenRow | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    return (<div ref={listRef} role="menu" aria-label={label} style={{ width }} onScroll={() => setOpenRow(null)} onClick={(event) => event.stopPropagation()} className="max-h-[380px] overflow-y-auto rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-pop)] outline-none">
      {items.map((item) => (<SubmenuRow key={item.id} item={item} openRow={openRow} setOpenRow={setOpenRow} closeMenu={closeMenu} listRef={listRef}/>))}
    </div>);
}

/** The rows of one list in DOM order — never those of a panel nested inside it. */
export function rowsOf(list: HTMLElement | null): HTMLButtonElement[] {
    if (!list)
        return [];
    const rows: HTMLButtonElement[] = [];
    for (const child of list.children) {
        const row = child.querySelector<HTMLButtonElement>('[data-submenu-row]');
        // A panel's own rows are one level deeper: they belong to the panel, not to this list.
        if (row && row.parentElement === child)
            rows.push(row);
    }
    return rows;
}

/**
 * Where a key takes the focus inside one list: the neighbouring enabled row, wrapping at the ends,
 * or the first or last of them.
 */
export function stepFocus(list: HTMLElement | null, from: HTMLElement, step: 1 | -1 | 'first' | 'last'): void {
    const rows = rowsOf(list).filter((row) => !row.disabled);
    if (rows.length === 0)
        return;
    const index = rows.indexOf(from as HTMLButtonElement);
    if (step === 'first' || (step === 1 && index < 0)) {
        rows[0]?.focus({ preventScroll: true });
        return;
    }
    if (step === 'last' || (step === -1 && index < 0)) {
        rows[rows.length - 1]?.focus({ preventScroll: true });
        return;
    }
    rows[(index + step + rows.length) % rows.length]?.focus({ preventScroll: true });
}

/** What the keys do on one row: step into a panel, move along the list, or step back out of it. */
export function rowKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, row: {
    item: MenuItem;
    list: HTMLElement | null;
    openPanel: (focus: boolean) => void;
    leavePanel: (() => void) | null;
}): void {
    const { item, list, openPanel, leavePanel } = row;
    if (item.submenu && STEP_IN_KEYS.includes(event.key)) {
        event.preventDefault();
        openPanel(true);
        return;
    }
    const step = STEP_KEYS[event.key];
    if (step) {
        event.preventDefault();
        stepFocus(list, event.currentTarget, step);
        return;
    }
    if (event.key === 'ArrowLeft' && leavePanel) {
        event.preventDefault();
        leavePanel();
    }
}

/** Closes a row's panel and hands the focus back to the row that opened it. */
export function closeRowPanel(list: HTMLElement | null, id: string, setOpenRow: Dispatch<SetStateAction<OpenRow | null>>): void {
    setOpenRow(null);
    list?.querySelector<HTMLElement>(`[data-submenu-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

export function rowElementOf(list: HTMLElement | null, id: string): HTMLElement | null {
    return list?.querySelector<HTMLElement>(`[data-submenu-row="${CSS.escape(id)}"]`) ?? null;
}

/**
 * Where a panel goes: beside the row that opened it, flipped to the other side and clamped when the
 * near edge of the viewport is closer than the panel is wide.
 */
export function panelPosition(rowElement: HTMLElement, panel: HTMLElement): { top: number, left: number } {
    const rect = rowElement.getBoundingClientRect();
    const viewport = getVisibleViewport();
    let left = rect.right - NESTED_GAP;
    if (left + panel.offsetWidth > viewport.right - NESTED_MARGIN)
        left = Math.max(viewport.left + NESTED_MARGIN, rect.left - panel.offsetWidth + NESTED_GAP);
    let top = rect.top - NESTED_GAP * 2;
    if (top + panel.offsetHeight > viewport.bottom - NESTED_MARGIN)
        top = Math.max(viewport.top + NESTED_MARGIN, viewport.bottom - panel.offsetHeight - NESTED_MARGIN);
    const origin = containingBlockOrigin(panel);
    return { top: top - origin.y, left: left - origin.x };
}

/**
 * Where a `fixed` box inside `element` is placed from: the viewport, unless an ancestor establishes
 * a containing block of its own — and the menu's own pop-in animation does. `anim-pop` fills
 * forwards, so the transform it settles on is the identity matrix rather than `none`, which still
 * counts; a panel that read the row's box as viewport coordinates was then drawn a whole submenu
 * down and to the right of it, off screen.
 *
 * A blurred ancestor would join this list, but the blur budget guard keeps that property out of the
 * app entirely, so there is nothing here to test for.
 */
export function containingBlockOrigin(element: HTMLElement): { x: number, y: number } {
    for (let node = element.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const isContainingBlock = style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none' || style.willChange.includes('transform');
        if (!isContainingBlock)
            continue;
        const rect = node.getBoundingClientRect();
        // The block such a box is placed in is the ancestor's padding box, which starts inside its border.
        return { x: rect.left + node.clientLeft, y: rect.top + node.clientTop };
    }
    return { x: 0, y: 0 };
}

/** The way out of the panel a list sits in, told to the rows rather than walked off the DOM. */
export const ClosePanelContext = createContext<(() => void) | null>(null);

export function SubmenuRow({ item, openRow, setOpenRow, closeMenu, listRef }: {
    item: MenuItem;
    openRow: OpenRow | null;
    setOpenRow: Dispatch<SetStateAction<OpenRow | null>>;
    closeMenu: () => void;
    listRef: RefObject<HTMLDivElement | null>;
}) {
    const open = openRow?.id === item.id;
    const closePanel = useContext(ClosePanelContext);
    const panelId = useId();
    return (<div>
      {item.separatorBefore && <div role="separator" className="my-1 h-px bg-[var(--border-subtle)]"/>}
      <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked === undefined ? undefined : item.checked} aria-haspopup={item.submenu ? 'menu' : undefined} aria-expanded={item.submenu ? open : undefined} {...(open && item.submenu ? { 'aria-controls': panelId } : {})} data-submenu-row={item.id} disabled={item.disabled} onMouseEnter={() => setOpenRow(item.submenu ? { id: item.id, focus: false } : null)} onKeyDown={(event) => rowKeyDown(event, {
        item,
        list: listRef.current,
        openPanel: (focus) => setOpenRow(item.submenu ? { id: item.id, focus } : null),
        leavePanel: closePanel,
      })} onClick={() => {
        if (item.submenu) {
            setOpenRow({ id: item.id, focus: false });
            return;
        }
        item.onSelect?.();
        closeMenu();
      }} className={cn('flex h-[30px] w-full items-center gap-2.5 rounded-[var(--r-sm)] px-2 text-left text-[length:var(--text-12-5)] transition-colors duration-[80ms] disabled:pointer-events-none disabled:opacity-40', 'hover:bg-[var(--bg-hover)]', item.tone === 'danger' ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]')}>
        {item.icon && <span className="flex size-4 shrink-0 items-center justify-center opacity-85">{item.icon}</span>}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.checked && <Check size={13} className="shrink-0 text-[var(--accent)]"/>}
        {item.submenu && <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]"/>}
      </button>
      {open && item.submenu && (<NestedPanel id={panelId} listRef={listRef} row={openRow!} label={item.label} onClose={() => closeRowPanel(listRef.current, item.id, setOpenRow)}>
          {typeof item.submenu === 'function' ? item.submenu({ closeMenu }) : item.submenu}
        </NestedPanel>)}
    </div>);
}

/**
 * One level further in. It is a DOM child of the list it belongs to (see `SubmenuList`), so its box
 * is read from `fixed` coordinates taken off the row's own — shifted back into whatever block
 * `fixed` really resolves against — and its content is whatever the row's `submenu` renders, a
 * `SubmenuList` of its own when the items nest again.
 */
export function NestedPanel({ id, listRef, row, label, children, onClose }: {
    id: string;
    listRef: RefObject<HTMLDivElement | null>;
    row: OpenRow;
    label: string;
    children: ReactNode;
    onClose: () => void;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ top: number, left: number } | null>(null);
    // useEscape runs the top of its stack and nothing else, so the panel takes Escape before the
    // menu that owns it does and the levels close one at a time.
    useEscape(true, onClose);

    const measure = useCallback(() => {
        const rowElement = rowElementOf(listRef.current, row.id);
        const panel = panelRef.current;
        if (!rowElement || !panel)
            return;
        setPosition(panelPosition(rowElement, panel));
    }, [listRef, row.id]);

    useLayoutEffect(() => {
        measure();
    }, [measure]);

    // Re-measured while open: the panel hangs off its row's box, so anything that moves that box —
    // the window resizing, the page scrolling under it — would otherwise leave it behind.
    useEffect(() => {
        window.addEventListener('resize', measure);
        window.addEventListener('scroll', measure, true);
        return () => {
            window.removeEventListener('resize', measure);
            window.removeEventListener('scroll', measure, true);
        };
    }, [measure]);

    // Only a keyboard opening steps in: the pointer is already where it wants to be, and taking the
    // focus out of the list under it would be a surprise.
    useEffect(() => {
        if (!row.focus)
            return;
        panelRef.current?.querySelector<HTMLElement>('button:not([disabled]), input, [href]')?.focus({ preventScroll: true });
    }, [row.focus, row.id]);

    return (<div ref={panelRef} id={id} role="menu" aria-label={label} style={{ top: position?.top ?? 0, left: position?.left ?? 0 }} className={cn('anim-pop fixed outline-none', !position && 'invisible')} onClick={(event) => event.stopPropagation()}>
      <ClosePanelContext.Provider value={onClose}>{children}</ClosePanelContext.Provider>
    </div>);
}
