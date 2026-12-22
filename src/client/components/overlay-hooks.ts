/** Shared overlay interaction helpers for focus, scroll lock, Escape and outside clicks. */
import { createContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { isImeComposing } from '../lib/ime'
export const escStack: (() => void)[] = [];

/**
 * A field that gives Escape its own meaning — cancelling a rename should not be the gesture that
 * closes the panel holding it. Such a field marks itself and the overlay layers stand aside.
 */
export function ownsEscape(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest('[data-owns-escape]'));
}

export function useEscape(active: boolean, onEscape: () => void): void {
    const callbackRef = useRef(onEscape);
    callbackRef.current = onEscape;
    useEffect(() => {
        if (!active)
            return;
        const handler = () => callbackRef.current();
        escStack.push(handler);
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || isImeComposing(event) || event.repeat || event.defaultPrevented)
                return;
            if (ownsEscape(event.target))
                return;
            const top = escStack[escStack.length - 1];
            if (top !== handler)
                return;
            event.preventDefault();
            event.stopPropagation();
            handler();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            const index = escStack.indexOf(handler);
            if (index >= 0)
                escStack.splice(index, 1);
        };
    }, [active]);
}

export function useClickOutside(refs: RefObject<HTMLElement | null>[], active: boolean, onOutside: () => void): void {
    const refsRef = useRef(refs);
    const callbackRef = useRef(onOutside);
    refsRef.current = refs;
    callbackRef.current = onOutside;
    useEffect(() => {
        if (!active)
            return;
        const handler = (event: MouseEvent) => {
            const target = event.target as Node;
            if (refsRef.current.some((ref) => ref.current?.contains(target)))
                return;
            callbackRef.current();
        };

        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [active]);
}

/**
 * The control the reader was on before a surface took the caret away.
 *
 * A dialog that focuses a field of its own cannot ask `document.activeElement` where to go back to: by the
 * time the hook runs, `autoFocus` has already moved the caret inside the panel, and that node dies with the
 * panel — so every such dialog left the reader nowhere. This remembers the last focus that landed *outside*
 * a surface, which is the control the reader was using when the dialog opened. It listens from import time
 * because the trigger's own focus event arrives before any dialog exists: a listener installed when the
 * first dialog opened would miss exactly the one dialog it was installed for.
 */
export const SURFACE_SELECTOR = '[role="dialog"], [role="menu"], [aria-modal="true"]';

export let lastOutsideCaret: HTMLElement | null = null;

document.addEventListener('focusin', (event) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target || target.closest(SURFACE_SELECTOR))
        return;
    lastOutsideCaret = target;
}, true);

/** The caret a panel should hand back to: itself if it is outside the panel, else the trigger it stole from. */
export function caretBeforePanel(caret: HTMLElement | null, panel: HTMLElement | null): HTMLElement | null {
    if (caret && !panel?.contains(caret))
        return caret;
    return lastOutsideCaret?.isConnected ? lastOutsideCaret : null;
}

/**
 * Hand the caret back to the place a surface took it from, or to the app frame when that place is gone.
 *
 * A surface usually closes over the control that opened it, and `isConnected` is what keeps a stale
 * reference from being focused into nothing. But a dialog can also close over the row it just deleted —
 * then its trigger left the document with the whole list row, and the caret would be dropped on
 * `document.body`, one Tab away from the browser's own chrome and with no announcement of where the
 * reader is. The frame every app hangs in is the last container that is always there, and it carries
 * `data-app-frame` so this is the one place that has to know about it.
 */
export function returnCaret(target: HTMLElement | null): void {
    if (target?.isConnected) {
        target.focus({ preventScroll: true });
        return;
    }
    document.querySelector<HTMLElement>('[data-app-frame]')?.focus({ preventScroll: true });
}

/**
 * Move the caret into a panel while it is open, and hand it back when it closes.
 *
 * A grid of tiles — the label's icon and colour board, the lunar month and day lists — is read with Tab
 * like any other control, but a panel that opens on a click leaves the caret on the trigger, so the first
 * Tab goes to whatever follows the trigger in the document instead of into the panel the reader is looking
 * at. `Menu` walks its own rows with an arrow cursor rather than Tab, so it keeps its own focus effect;
 * these panels are a handful of buttons and need only the two ends of the same promise.
 */
export function usePanelCaret(active: boolean, panelRef: RefObject<HTMLElement | null>, anchorRef: RefObject<HTMLElement | null>): void {
    useEffect(() => {
        if (!active)
            return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        panelRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus({ preventScroll: true });
        return () => {
            // The trigger wins over whatever had the caret: a panel opens on a click on it, and some
            // engines leave a clicked button unfocused, so returning to "previous" would drop the reader
            // back on the page body with nothing to Tab from.
            returnCaret(anchorRef.current ?? previous);
        };
    }, [active, panelRef, anchorRef]);
}

export let scrollLockCount = 0;

export let unlockedBodyOverflow = '';

export function useLockScroll(active: boolean): void {
    useLayoutEffect(() => {
        if (!active)
            return;
        if (scrollLockCount === 0)
            unlockedBodyOverflow = document.body.style.overflow;
        scrollLockCount++;
        document.body.style.overflow = 'hidden';
        return () => {
            scrollLockCount = Math.max(0, scrollLockCount - 1);
            if (scrollLockCount === 0)
                document.body.style.overflow = unlockedBodyOverflow;
        };
    }, [active]);
}

export const dialogStack: symbol[] = [];

/** The active dialog panel that nested menus should portal into instead of escaping to `body`. */
export const OverlayPortalContext = createContext<HTMLElement | null>(null);

/**
 * Whether any dialog, drawer or menu currently owns the keyboard.
 *
 * Features that bind global shortcuts need this to avoid firing underneath an overlay, and reading the
 * DOM for `[role="dialog"]` is a guess about someone else's markup: it breaks the moment a layer is
 * rendered without that role, and it silently stops guarding. This is the stack those components already
 * keep for their own focus trapping.
 */
export function hasOpenLayer(): boolean {
    return dialogStack.length > 0;
}

/**
 * Registers an open layer for `hasOpenLayer` without taking the caret.
 *
 * A menu runs its own keyboard contract — it never traps focus the way a dialog does — but a global
 * shortcut still must not fire underneath one, so it claims a slot on the same stack.
 */
export function useLayerRegistration(active: boolean): void {
    useEffect(() => {
        if (!active)
            return;
        const token = Symbol('layer');
        dialogStack.push(token);
        return () => {
            const index = dialogStack.indexOf(token);
            if (index >= 0)
                dialogStack.splice(index, 1);
        };
    }, [active]);
}

export const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(',');

export function useDialogInert<T extends HTMLElement>(active: boolean, panelRef: RefObject<T | null>): void {
    useEffect(() => {
        if (!active)
            return;
        const restored: Array<{ element: HTMLElement; inert: boolean; ariaHidden: string | null }> = [];
        const hide = (element: HTMLElement) => {
            restored.push({ element, inert: element.hasAttribute('inert'), ariaHidden: element.getAttribute('aria-hidden') });
            element.setAttribute('inert', '');
            element.setAttribute('aria-hidden', 'true');
        };
        let branch: HTMLElement | null = panelRef.current;
        while (branch?.parentElement && branch.parentElement !== document.body) {
            const parent = branch.parentElement;
            for (const sibling of parent.children) {
                if (sibling !== branch && sibling instanceof HTMLElement)
                    hide(sibling);
            }
            branch = parent;
        }
        if (branch?.parentElement === document.body) {
            for (const sibling of document.body.children) {
                if (sibling !== branch && sibling instanceof HTMLElement)
                    hide(sibling);
            }
        }
        return () => {
            for (const entry of restored) {
                if (!entry.inert)
                    entry.element.removeAttribute('inert');
                if (entry.ariaHidden === null)
                    entry.element.removeAttribute('aria-hidden');
                else
                    entry.element.setAttribute('aria-hidden', entry.ariaHidden);
            }
        };
    }, [active, panelRef]);
}

export function useDialogFocus<T extends HTMLElement>(active: boolean, panelRef: RefObject<T | null>, initialFocusRef?: RefObject<HTMLElement | null>): void {
    useEffect(() => {
        if (!active)
            return;
        const token = Symbol('dialog');
        const caret = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previousFocus = caretBeforePanel(caret, panelRef.current);
        dialogStack.push(token);
        const panel = panelRef.current;
        const requestedInitial = initialFocusRef?.current ??
            panel?.querySelector<HTMLElement>('[data-autofocus]');
        const initial = requestedInitial && isAvailableFocusTarget(requestedInitial)
            ? requestedInitial
            : [...(panel?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [])]
                .find(isAvailableFocusTarget);
        const focusInitial = () => {
            if (!panel?.isConnected) return;
            (initial ?? panel)?.focus({ preventScroll: true });
        };
        focusInitial();
        const focusFrame = requestAnimationFrame(focusInitial);
        // A `loading` primary Button renders `disabled`, and Chromium drops the caret from a button it
        // has just disabled, so the whole request would otherwise be spent with focus on `<body>` —
        // outside this panel, where the Tab guard below cannot see it, so Tab walks the page behind the
        // open dialog. Any caret that escapes to the document is pulled back, preferring the field the
        // reader was last in, because that is where a refused submit has to be corrected.
        let lastCaret: HTMLElement | null = null;
        let lastField: HTMLElement | null = null;
        const onFocusIn = (event: FocusEvent) => {
            const target = event.target;
            if (!(target instanceof HTMLElement) || !panelRef.current?.contains(target) || !isAvailableFocusTarget(target))
                return;
            lastCaret = target;
            if (/^(input|textarea|select)$/.test(target.tagName.toLowerCase()) || target.isContentEditable)
                lastField = target;
        };
        const keepCaretInside = (event: FocusEvent) => {
            if (!caretLeavesPanel(event, panelRef.current))
                return;
            queueMicrotask(() => {
                if (dialogStack[dialogStack.length - 1] !== token)
                    return;
                const current = document.activeElement;
                if (current && current !== document.body && current !== document.documentElement)
                    return;
                const live = panelRef.current;
                if (!live?.isConnected)
                    return;
                const takesFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
                    element !== undefined && element !== null && live.contains(element) && element.isConnected && isAvailableFocusTarget(element);
                const available = [...live.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(isAvailableFocusTarget);
                const back = takesFocus(lastCaret) ? lastCaret
                    : takesFocus(lastField) ? lastField
                        : takesFocus(initial) ? initial
                            : available[0] ?? live;
                back.focus({ preventScroll: true });
            });
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Tab' || dialogStack[dialogStack.length - 1] !== token)
                return;
            const currentPanel = panelRef.current;
            if (!currentPanel)
                return;
            const focusable = [...currentPanel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
                .filter(isAvailableFocusTarget);
            if (focusable.length === 0) {
                event.preventDefault();
                currentPanel.focus({ preventScroll: true });
                return;
            }
            const current = document.activeElement as HTMLElement | null;
            // A menu inside this panel is part of its tab order. Only a deliberately external menu
            // keeps its own traversal outside the dialog's focus trap.
            if (current && !currentPanel.contains(current) && current.closest('[role="menu"]'))
                return;
            const index = current ? focusable.indexOf(current) : -1;
            if (event.shiftKey && index <= 0) {
                event.preventDefault();
                focusable[focusable.length - 1]?.focus({ preventScroll: true });
            }
            else if (!event.shiftKey && (index < 0 || index === focusable.length - 1)) {
                event.preventDefault();
                focusable[0]?.focus({ preventScroll: true });
            }
        };
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('focusin', onFocusIn, true);
        document.addEventListener('focusout', keepCaretInside, true);
        return () => {
            cancelAnimationFrame(focusFrame);
            document.removeEventListener('keydown', onKeyDown, true);
            document.removeEventListener('focusin', onFocusIn, true);
            document.removeEventListener('focusout', keepCaretInside, true);
            const index = dialogStack.indexOf(token);
            if (index >= 0)
                dialogStack.splice(index, 1);
            returnCaret(previousFocus);
        };
    }, [active, initialFocusRef, panelRef]);
}

/**
 * Whether a `focusout` means the caret is leaving the panel rather than moving within it.
 *
 * A `focusout` is dispatched before the element that is about to take the caret has it, so the restore
 * scheduled from it runs while the document still reports `body`. Reading that gap as "the caret fell
 * out" made every mouse-driven focus change inside a dialog get undone — clicking a field did nothing
 * while Tab, which moves the caret itself, kept working. The next target is the one fact that tells a
 * transfer apart from a loss, so it decides here instead of after the fact.
 */
export function caretLeavesPanel(event: Pick<FocusEvent, 'relatedTarget'>, panel: HTMLElement | null): boolean {
    const next = event.relatedTarget;
    return !(next instanceof HTMLElement && panel?.contains(next));
}

export function isAvailableFocusTarget(element: HTMLElement): boolean {
    return !element.matches(':disabled') && !element.closest('[hidden], [aria-hidden="true"]');
}
