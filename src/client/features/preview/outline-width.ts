export const OUTLINE_DEFAULT_WIDTH = 220;
export const OUTLINE_MIN_WIDTH = 180;
export const OUTLINE_MAX_WIDTH = 320;
const STORAGE_KEY = 'inkstone:outline-width';

export function clampOutlineWidth(width: number): number {
  if (!Number.isFinite(width))
    return OUTLINE_DEFAULT_WIDTH;
  return Math.min(OUTLINE_MAX_WIDTH, Math.max(OUTLINE_MIN_WIDTH, Math.round(width)));
}

export function loadOutlineWidth(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? OUTLINE_DEFAULT_WIDTH : clampOutlineWidth(Number(raw));
  } catch {
    // Best-effort preference read: private mode or disabled storage falls back to the default width.
    return OUTLINE_DEFAULT_WIDTH;
  }
}

export function saveOutlineWidth(width: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampOutlineWidth(width)));
  } catch {
    // Best-effort preference write: a full or blocked storage must not break resizing.
  }
}
