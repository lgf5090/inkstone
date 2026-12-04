/**
 * The one door onto the queue of writes that never reached the server.
 *
 * The dialog belongs to the save indicator, which is the only place that knows whether it is mounted,
 * but the failures that need explaining are discovered by the store. A module-level opener keeps the
 * store from importing a component and keeps the dialog from becoming global state.
 */
let opener: (() => void) | null = null

export function requestSyncIssues(): void {
  opener?.()
}

export function registerSyncIssuesOpener(next: (() => void) | null): void {
  opener = next
}
