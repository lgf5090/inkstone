import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type ReactElement, type RefObject, type SetStateAction, } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, Search, X } from 'lucide-react';
import { cn } from '../lib/cn';
import { fuzzyMatch } from '../lib/fuzzy';
import { Z_INDEX } from '../lib/z-index';
import { useFilterInput } from './FilterInput';
import { Button, IconButton, Kbd } from './primitives';
import { FIELD_BASE } from './form';
import { t } from "../lib/i18n";
import { getVisibleViewport } from '../lib/viewport';
import { isImeComposing, isEnterKey } from '../lib/ime';
import { usePinyinVersion } from '../lib/pinyin'


const escStack: (() => void)[] = [];
/**
 * A field that gives Escape its own meaning — cancelling a rename should not be the gesture that
 * closes the panel holding it. Such a field marks itself and the overlay layers stand aside.
 */
function ownsEscape(target: EventTarget | null): boolean {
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
const SURFACE_SELECTOR = '[role="dialog"], [role="menu"], [aria-modal="true"]';
let lastOutsideCaret: HTMLElement | null = null;
document.addEventListener('focusin', (event) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target || target.closest(SURFACE_SELECTOR))
        return;
    lastOutsideCaret = target;
}, true);
/** The caret a panel should hand back to: itself if it is outside the panel, else the trigger it stole from. */
function caretBeforePanel(caret: HTMLElement | null, panel: HTMLElement | null): HTMLElement | null {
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
function returnCaret(target: HTMLElement | null): void {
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
let scrollLockCount = 0;
let unlockedBodyOverflow = '';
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
const dialogStack: symbol[] = [];
/** The active dialog panel that nested menus should portal into instead of escaping to `body`. */
const OverlayPortalContext = createContext<HTMLElement | null>(null);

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
const FOCUSABLE_SELECTOR = [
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

function isAvailableFocusTarget(element: HTMLElement): boolean {
    return !element.matches(':disabled') && !element.closest('[hidden], [aria-hidden="true"]');
}

export function Modal({ open, onClose, title, description, children, footer, width = 560, className, bodyClassName, variant = 'dialog', ariaLabel, dismissible = true, }: {
    open: boolean;
    onClose: () => void;
    title?: ReactNode;
    description?: ReactNode;
    children: ReactNode;
    footer?: ReactNode;
    width?: number;
    className?: string;
    bodyClassName?: string;
    /** `fullscreen` fills the viewport and hands the body to a single surface (e.g. a mind map). */
    variant?: 'dialog' | 'fullscreen';
    /** Accessible name for a surface that renders its own heading instead of using `title`. */
    ariaLabel?: string;
    /**
     * False for a dialog holding work a dismissal would lose — a save still in flight, where closing the
     * panel is exactly how a reader loses the draft they were refused. Escape, the backdrop and the close
     * button all stand down while it is false.
     */
    dismissible?: boolean;
}) {
    const fullscreen = variant === 'fullscreen';
    const panelRef = useRef<HTMLDivElement>(null);
    const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);
    const setPanelRef = useCallback((panel: HTMLDivElement | null) => {
        panelRef.current = panel;
        setPortalContainer(panel);
    }, []);
    const titleId = useId();
    const descriptionId = useId();
    // Asked for but not allowed, the gesture is still taken: leaving Escape unanswered would hand it to
    // whatever overlay sits behind this one, which would close a panel the reader never touched.
    const requestClose = () => {
        if (dismissible)
            onClose();
    };
    useEscape(open, requestClose);
    useLockScroll(open);
    useDialogFocus(open, panelRef);
    // Fullscreen surfaces own their own inert pass (WebSSH's terminal pane does), so the shared
    // dialog only hides the page behind a regular modal.
    useDialogInert(open && !fullscreen, panelRef);
    if (!open)
        return null;
    return createPortal(
    <OverlayPortalContext.Provider value={portalContainer}>
    <div className={cn('app-viewport-fixed fixed z-[var(--z-modal)] flex items-end justify-center overflow-hidden md:items-start md:overflow-y-auto md:p-8', fullscreen && 'md:overflow-hidden md:p-0')}>
      <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={requestClose} aria-hidden="true"/>
      <div ref={setPanelRef} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-describedby={description ? descriptionId : undefined} aria-label={title ? undefined : (ariaLabel ?? t("overlay.dialog"))} tabIndex={-1} className={cn('anim-pop relative flex w-full flex-col outline-none', fullscreen
        ? 'h-[100dvh] max-h-none border-0 md:h-[100dvh] md:my-0 md:rounded-none'
        : 'max-h-[calc(var(--app-viewport-height,100dvh)-env(safe-area-inset-top))] rounded-t-[var(--r-2xl)] border border-b-0 border-[var(--border-default)] bg-[var(--bg-overlay)] shadow-[var(--shadow-modal)] md:my-auto md:max-h-[calc(var(--app-viewport-height,100dvh)-4rem)] md:rounded-[var(--r-2xl)] md:border-b', className)} style={fullscreen ? undefined : { maxWidth: width }}>
        {(title || description) && (<div className="flex shrink-0 items-start justify-between gap-4 px-4 pt-4 pb-3 md:px-5">
            <div className="min-w-0">
              {title && (<h2 id={titleId} className="text-[length:var(--text-15)] font-semibold tracking-[-0.012em] break-words text-[var(--text-primary)] [overflow-wrap:anywhere]">
                  {title}
                </h2>)}
              {description && (<p id={descriptionId} className="mt-1 text-[length:var(--text-12-5)] leading-relaxed text-[var(--text-tertiary)]">
                  {description}
                </p>)}
            </div>
            {dismissible && (
              <Tooltip label={t("common.close")} combo="escape" side="left">
                <IconButton label={t("common.close")} size="sm" onClick={requestClose} className="size-11 -mr-1 -mt-0.5 md:size-7">
                  <X size={15}/>
                </IconButton>
              </Tooltip>
            )}
          </div>)}
        <div data-modal-body="" className={cn('min-h-0 overflow-y-auto overscroll-contain px-4 md:px-5', footer ? 'pb-4 md:pb-5' : 'pb-[calc(1rem+env(safe-area-inset-bottom))] md:pb-5', fullscreen && 'flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0', bodyClassName)}>{children}</div>
        {footer && (<div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] md:px-5 md:py-3">
            {footer}
          </div>)}
      </div>
    </div>
    </OverlayPortalContext.Provider>, document.body);
}

interface ConfirmOptions {
    title: string;
    description?: ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: 'default' | 'danger';
}
interface ConfirmRequest {
    options: ConfirmOptions;
    resolve: (value: boolean) => void;
}
let enqueueConfirm: ((request: ConfirmRequest) => void) | null = null;

export function confirm(options: ConfirmOptions): Promise<boolean> {
    // With no host mounted there is no dialog to show, so the only answer we may give is the
    // cancelling one. Falling back to `window.confirm` would reintroduce a native prompt.
    if (!enqueueConfirm)
        return Promise.resolve(false);
    return new Promise((resolve) => {
        enqueueConfirm?.({ options, resolve });
    });
}
export function ConfirmHost() {
    const [current, setCurrent] = useState<ConfirmRequest | null>(null);
    const currentRef = useRef<ConfirmRequest | null>(null);
    const queueRef = useRef<ConfirmRequest[]>([]);
    useEffect(() => {
        enqueueConfirm = (request) => {
            if (currentRef.current) {
                queueRef.current.push(request);
                return;
            }
            currentRef.current = request;
            setCurrent(request);
        };
        return () => {
            enqueueConfirm = null;
            currentRef.current?.resolve(false);
            for (const request of queueRef.current)
                request.resolve(false);
            currentRef.current = null;
            queueRef.current = [];
        };
    }, []);
    const finish = useCallback((request: ConfirmRequest | null, value: boolean) => {
        if (!request || currentRef.current !== request)
            return;
        request.resolve(value);
        const next = queueRef.current.shift() ?? null;
        currentRef.current = next;
        setCurrent(next);
    }, []);
    const options = current?.options;
    const danger = options?.tone === 'danger';
    return (<Modal open={Boolean(current)} onClose={() => finish(current, false)} title={options?.title} description={options?.description} width={440} footer={<>
          <Button variant="ghost" onClick={() => finish(current, false)} data-autofocus={danger ? true : undefined}>
            {options?.cancelLabel ?? t("common.cancel")}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => finish(current, true)} data-autofocus={danger ? undefined : true}>
            {options?.confirmLabel ?? t("overlay.confirm")}
          </Button>
        </>}>
      <div />
    </Modal>);
}

export interface PromptOptions {
    title: string;
    description?: ReactNode;
    placeholder?: string;
    defaultValue?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    /**
     * Keep the spaces the user typed. A line prefix or a numbering template is often made of them,
     * and the default trim would turn `{n}. ` into `{n}.` and glue the number to the text.
     */
    preserveSpaces?: boolean;
    /**
     * The input's type. A password field keeps the value out of the DOM's visible text and lets the
     * browser offer its own reveal control; the lock dialogs are the caller that needs this.
     */
    inputType?: 'text' | 'password';
}
interface PromptRequest {
    options: PromptOptions;
    resolve: (value: string | null) => void;
}
let enqueuePrompt: ((request: PromptRequest) => void) | null = null;

export function prompt(options: PromptOptions): Promise<string | null> {
    // Same contract as `confirm`: with no host mounted there is no dialog to show, and falling back
    // to `window.prompt` would reintroduce a native prompt.
    if (!enqueuePrompt)
        return Promise.resolve(null);
    return new Promise((resolve) => {
        enqueuePrompt?.({ options, resolve });
    });
}

export function PromptHost() {
    const [current, setCurrent] = useState<PromptRequest | null>(null);
    const currentRef = useRef<PromptRequest | null>(null);
    const queueRef = useRef<PromptRequest[]>([]);
    useEffect(() => {
        enqueuePrompt = (request) => {
            if (currentRef.current) {
                queueRef.current.push(request);
                return;
            }
            currentRef.current = request;
            setCurrent(request);
        };
        return () => {
            enqueuePrompt = null;
            currentRef.current?.resolve(null);
            for (const request of queueRef.current)
                request.resolve(null);
            currentRef.current = null;
            queueRef.current = [];
        };
    }, []);
    const finish = useCallback((request: PromptRequest | null, value: string | null) => {
        if (!request || currentRef.current !== request)
            return;
        request.resolve(value);
        const next = queueRef.current.shift() ?? null;
        currentRef.current = next;
        setCurrent(next);
    }, []);
    // Keyed on the request, so a second prompt in the queue cannot inherit the text typed for the
    // first one — the dialog's own state is what holds it.
    return current ? <PromptDialog request={current} finish={finish}/> : null;
}

function PromptDialog({ request, finish }: { request: PromptRequest; finish: (request: PromptRequest | null, value: string | null) => void }) {
    const [value, setValue] = useState(request.options.defaultValue ?? '');
    useEffect(() => {
        setValue(request.options.defaultValue ?? '');
    }, [request]);
    const submit = request.options.preserveSpaces ? value : value.trim();
    return (<Modal open onClose={() => finish(request, null)} title={request.options.title} description={request.options.description} width={420} footer={<>
          <Button variant="ghost" onClick={() => finish(request, null)}>
            {request.options.cancelLabel ?? t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!submit} onClick={() => finish(request, submit)}>
            {request.options.confirmLabel ?? t("overlay.confirm")}
          </Button>
        </>}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (submit)
            finish(request, submit);
    }} className="mt-[var(--sp-2)]">
        <input data-autofocus type={request.options.inputType ?? 'text'} className={`${FIELD_BASE} h-9`} value={value} placeholder={request.options.placeholder} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        // Enter has to be cancelled before it commits: committing opens the next dialog in the
        // queue, and the browser runs this keydown's default action after the handler returns.
        if (isEnterKey(event)) {
            event.preventDefault();
            if (submit)
                finish(request, submit);
            return;
        }
        if (event.key === 'Escape')
            finish(request, null);
    }}/>
      </form>
    </Modal>);
}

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
function labelMatches(label: string, query: string): boolean {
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
interface OpenSubmenu {
    id: string;
    rect: DOMRect;
    focus: boolean;
}
const SUBMENU_VIEWPORT_MARGIN = 8;
const SUBMENU_GAP = 2;
/** How far below a panel its own chrome may be nested before the scan gives up. */
const OPAQUE_FILL_SCAN_LIMIT = 48;

/** `rgb()`/`oklab()` with no alpha channel is opaque; an explicit channel has to reach 1. */
export function isOpaqueBackgroundColor(color: string): boolean {
    if (color === 'transparent' || color === 'none' || color === '')
        return false;
    const alpha = alphaChannel(color);
    return alpha === null ? true : alpha >= 1;
}

/** The alpha a computed color declares, or null when it declares none. Percentages are fractions. */
function alphaChannel(color: string): number | null {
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
const SUBMENU_TIER_STEP = Z_INDEX.submenu - Z_INDEX.pop;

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
function withTooltipDescription(node: ReactNode, id: string): ReactNode {
    if (!isValidElement(node)) return node;
    const props = node.props as { children?: ReactNode; 'aria-describedby'?: string };
    if (node.type === 'span' && isValidElement(props.children)) {
        return cloneElement(node, {}, withTooltipDescription(props.children, id));
    }
    const describedBy = [props['aria-describedby'], id].filter(Boolean).join(' ');
    return cloneElement(node as ReactElement<{ 'aria-describedby'?: string }>, { 'aria-describedby': describedBy });
}

export function Tooltip({ label, combo, children, side = 'bottom', delay = 420, }: {
    label: ReactNode;
    combo?: string;
    children: ReactNode;
    side?: 'top' | 'bottom' | 'left' | 'right';
    delay?: number;
}) {
    const holderRef = useRef<HTMLSpanElement>(null);
    const tooltipRef = useRef<HTMLDivElement>(null);
    const tooltipId = useId();
    const timerRef = useRef<number>(0);
    const touchTimerRef = useRef<number>(0);
    const [rect, setRect] = useState<DOMRect | null>(null);
    const [position, setPosition] = useState<TooltipPosition | null>(null);
    const measureAnchor = useCallback(() => {
        const anchor = holderRef.current?.firstElementChild;
        if (!(anchor instanceof Element))
            return null;
        const next = anchor.getBoundingClientRect();
        return next.width || next.height ? next : null;
    }, []);
    const show = () => {
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
            const next = measureAnchor();
            if (next) {
                setPosition(null);
                setRect(next);
            }
        }, delay);
    };
    const hide = () => {
        window.clearTimeout(timerRef.current);
        setPosition(null);
        setRect(null);
    };
    useEscape(Boolean(rect), hide);
    const trigger = rect ? withTooltipDescription(children, tooltipId) : children;
    useEffect(() => () => {
        window.clearTimeout(timerRef.current);
        window.clearTimeout(touchTimerRef.current);
    }, []);
    useLayoutEffect(() => {
        const tooltip = tooltipRef.current;
        if (!rect || !tooltip)
            return;
        setPosition(placeTooltip(rect, tooltip.getBoundingClientRect(), side));
    }, [combo, label, rect, side]);
    useEffect(() => {
        if (!rect)
            return;
        const update = () => {
            const next = measureAnchor();
            if (next)
                setRect(next);
            else {
                setPosition(null);
                setRect(null);
            }
        };
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        return () => {
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
        };
    }, [measureAnchor, rect]);
    const style: React.CSSProperties = position
        ? { top: position.top, left: position.left, visibility: 'visible' }
        : { top: 0, left: 0, visibility: 'hidden' };
    return (<>
      <span ref={holderRef} onMouseEnter={() => {
            if (typeof window.matchMedia !== 'function' || window.matchMedia('(hover: hover) and (pointer: fine)').matches)
                show();
        }} onMouseLeave={hide} onFocus={(event) => {
            if ((event.target as HTMLElement).matches(':focus-visible'))
                show();
        }} onBlur={hide} onTouchStart={() => {
            // A touch screen has no hover: a long press is the only way to ask what a glyph means.
            window.clearTimeout(touchTimerRef.current);
            touchTimerRef.current = window.setTimeout(show, 450);
        }} onTouchEnd={hide} onTouchCancel={hide} onTouchMove={hide} className="contents">
        {trigger}
      </span>
      {rect &&
            createPortal(<div id={tooltipId} ref={tooltipRef} role="tooltip" data-side={position?.side} className="anim-fade pointer-events-none fixed z-[var(--z-tooltip)] flex max-w-[calc(100vw-16px)] items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--border-default)] bg-[var(--bg-overlay)] px-2 py-1 text-[length:var(--text-11-5)] whitespace-nowrap text-[var(--text-secondary)] shadow-[var(--shadow-pop)]" style={style}>
            {label}
            {combo && <Kbd combo={combo}/>}
          </div>, document.body)}
    </>);
}
type TooltipSide = 'top' | 'bottom' | 'left' | 'right';
interface TooltipPosition {
    top: number;
    left: number;
    side: TooltipSide;
}
function placeTooltip(anchor: DOMRect, tooltip: DOMRect, preferred: TooltipSide): TooltipPosition {
    const gap = 7;
    const padding = 8;
    const viewport = getVisibleViewport();
    const viewportLeft = viewport.left;
    const viewportTop = viewport.top;
    const viewportRight = viewport.right;
    const viewportBottom = viewport.bottom;
    let side = preferred;
    if (preferred === 'bottom' && anchor.bottom + gap + tooltip.height > viewportBottom - padding &&
        (anchor.top - gap - tooltip.height >= viewportTop + padding || anchor.top - viewportTop > viewportBottom - anchor.bottom)) {
        side = 'top';
    }
    else if (preferred === 'top' && anchor.top - gap - tooltip.height < viewportTop + padding &&
        (anchor.bottom + gap + tooltip.height <= viewportBottom - padding || viewportBottom - anchor.bottom > anchor.top - viewportTop)) {
        side = 'bottom';
    }
    else if (preferred === 'right' && anchor.right + gap + tooltip.width > viewportRight - padding &&
        (anchor.left - gap - tooltip.width >= viewportLeft + padding || anchor.left - viewportLeft > viewportRight - anchor.right)) {
        side = 'left';
    }
    else if (preferred === 'left' && anchor.left - gap - tooltip.width < viewportLeft + padding &&
        (anchor.right + gap + tooltip.width <= viewportRight - padding || viewportRight - anchor.right > anchor.left - viewportLeft)) {
        side = 'right';
    }
    const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
    if (side === 'top' || side === 'bottom') {
        return {
            side,
            top: side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - tooltip.height,
            left: clamp(anchor.left + anchor.width / 2 - tooltip.width / 2, viewportLeft + padding, viewportRight - tooltip.width - padding),
        };
    }
    return {
        side,
        top: clamp(anchor.top + anchor.height / 2 - tooltip.height / 2, viewportTop + padding, viewportBottom - tooltip.height - padding),
        left: side === 'right' ? anchor.right + gap : anchor.left - gap - tooltip.width,
    };
}
export function Drawer({ open, onClose, side = 'right', width = 380, children, title, zIndex = Z_INDEX.drawer, ariaLabel, leftOffset = 0, bodyClassName, className, footer, }: {
    open: boolean;
    onClose: () => void;
    side?: 'left' | 'right';
    width?: number;
    children: ReactNode;
    title?: ReactNode;
    zIndex?: number;
    /** Names the panel when it has no visible title; without one it would be the generic side panel. */
    ariaLabel?: string;
    leftOffset?: number;
    /** Padding belongs to the caller: a list wants it on the rows, a settings panel on the body. */
    bodyClassName?: string;
    /** Marks the panel itself, so a feature's own stylesheet can reach its header chrome — the close
        button lives outside `bodyClassName`'s subtree. */
    className?: string;
    /** Actions that stay visible while the body scrolls: save, batch delete and the like. */
    footer?: ReactNode;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    useEscape(open, onClose);
    useLockScroll(open);
    useDialogFocus(open, panelRef);
    useDialogInert(open, panelRef);
    if (!open)
        return null;
    return createPortal(<div className="app-viewport-fixed fixed" style={{ zIndex, left: leftOffset }}>
      <div className="anim-fade absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden="true"/>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : ariaLabel ?? t("overlay.side_panel")} tabIndex={-1} data-surface="drawer" className={cn('absolute top-0 bottom-0 flex flex-col border-[var(--border-default)] bg-[var(--bg-surface)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[var(--shadow-modal)] outline-none md:py-0', side === 'right' ? 'right-0 border-l' : 'left-0 border-r', className)} style={{
            width: Math.min(width, window.innerWidth < 768 ? window.innerWidth - leftOffset : window.innerWidth - 32),
            animation: `ink-slide-in-${side} var(--dur-slow) var(--ease-out) both`,
        }}>
        {title && (<header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
            <span id={titleId} className="min-w-0 flex-1 truncate pr-2 text-[length:var(--text-13)] font-semibold">{title}</span>
            <Tooltip label={t("common.close")} combo="escape" side="left">
              <IconButton label={t("common.close")} size="sm" onClick={onClose}>
                <X size={15}/>
              </IconButton>
            </Tooltip>
          </header>)}
        <div className={cn('min-h-0 flex-1 overflow-y-auto', bodyClassName)}>{children}</div>
        {footer && (<div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-3 py-2">{footer}</div>)}
      </div>
    </div>, document.body);
}

/** The gap a nested panel leaves beside the row that opened it. */
const NESTED_GAP = 2;
/** What a panel keeps clear of the viewport's edges. */
const NESTED_MARGIN = 8;
/** A row that opens a panel steps into it on these keys, rather than only opening it. */
const STEP_IN_KEYS = ['Enter', ' ', 'ArrowRight'];
/** The keys that move the focus along one list, and the ends they jump to. */
const STEP_KEYS: Record<string, 1 | -1 | 'first' | 'last'> = {
    ArrowDown: 1,
    ArrowUp: -1,
    Home: 'first',
    End: 'last',
};

interface OpenRow {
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
function rowsOf(list: HTMLElement | null): HTMLButtonElement[] {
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
function stepFocus(list: HTMLElement | null, from: HTMLElement, step: 1 | -1 | 'first' | 'last'): void {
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
function rowKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, row: {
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
function closeRowPanel(list: HTMLElement | null, id: string, setOpenRow: Dispatch<SetStateAction<OpenRow | null>>): void {
    setOpenRow(null);
    list?.querySelector<HTMLElement>(`[data-submenu-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function rowElementOf(list: HTMLElement | null, id: string): HTMLElement | null {
    return list?.querySelector<HTMLElement>(`[data-submenu-row="${CSS.escape(id)}"]`) ?? null;
}

/**
 * Where a panel goes: beside the row that opened it, flipped to the other side and clamped when the
 * near edge of the viewport is closer than the panel is wide.
 */
function panelPosition(rowElement: HTMLElement, panel: HTMLElement): { top: number, left: number } {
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
function containingBlockOrigin(element: HTMLElement): { x: number, y: number } {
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
const ClosePanelContext = createContext<(() => void) | null>(null);

function SubmenuRow({ item, openRow, setOpenRow, closeMenu, listRef }: {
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
function NestedPanel({ id, listRef, row, label, children, onClose }: {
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
