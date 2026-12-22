import { type ReactNode } from 'react'

import { fuzzyMatch } from '../lib/fuzzy'
import { Z_INDEX } from '../lib/z-index'

export interface MenuSubmenuContext {
    closeMenu: () => void;
}

export interface MenuItem {
    id: string;
    label: string;
    indent?: number;
    icon?: ReactNode;
    combo?: string;
    tone?: 'default' | 'danger';
    disabled?: boolean;
    /** Why a disabled row is disabled: shown on hover instead of silently vanishing the action. */
    reason?: string;
    checked?: boolean;
    /** Partially applied state for a checkbox row: some targets have it, some do not. */
    mixed?: boolean;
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
