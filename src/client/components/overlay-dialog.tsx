/** Modal, confirmation, prompt, and drawer components. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '../lib/cn'
import { Z_INDEX } from '../lib/z-index'
import { Button, IconButton } from './primitives'
import { FIELD_BASE } from './form'
import { t } from '../lib/i18n'
import { isImeComposing, isEnterKey } from '../lib/ime'
import { OverlayPortalContext, useDialogFocus, useDialogInert, useEscape, useLockScroll } from './overlay-hooks'
import { Tooltip } from './overlay-tooltip'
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

export interface ConfirmOptions {
    title: string;
    description?: ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: 'default' | 'danger';
}

export interface ConfirmRequest {
    options: ConfirmOptions;
    resolve: (value: boolean) => void;
}

export let enqueueConfirm: ((request: ConfirmRequest) => void) | null = null;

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

export interface PromptRequest {
    options: PromptOptions;
    resolve: (value: string | null) => void;
}

export let enqueuePrompt: ((request: PromptRequest) => void) | null = null;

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

export function PromptDialog({ request, finish }: { request: PromptRequest; finish: (request: PromptRequest | null, value: string | null) => void }) {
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

export function Drawer({ open, onClose, side = 'right', width = 380, children, title, zIndex = Z_INDEX.drawer, ariaLabel, leftOffset = 0, bodyClassName, className, footer, }: {
    open: boolean;
    onClose: () => void;
    side?: 'left' | 'right';
    /** A pixel width (clamped to the viewport) or any CSS width such as `min(760px, 100vw)`. */
    width?: number | string;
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
            width: typeof width === 'number' ? Math.min(width, window.innerWidth < 768 ? window.innerWidth - leftOffset : window.innerWidth - 32) : width,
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
