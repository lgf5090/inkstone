/**
 * Single source of truth for the notes module layout thresholds.
 *
 * CSS mirrors that cannot import these values:
 * - Tailwind `md:` = BREAKPOINT_TABLET_PX (768px)
 * - `app.css` mobile toolbar @media (max-width: 639px) = MOBILE_TOOLBAR_MAX_WIDTH_PX
 * - `properties.css` @container (max-width: 520px) = PROPERTY_COMPACT_CONTAINER_PX
 */
export const BREAKPOINT_TABLET_PX = 768;
export const BREAKPOINT_DESKTOP_PX = 1180;
export const TOUCH_LANDSCAPE_MAX_HEIGHT_PX = 600;
/** Below this workspace container width split view falls back to live mode. */
export const SPLIT_MIN_CONTAINER_PX = 640;
/** Below this workspace container width the outline opens in a drawer instead of docking. */
export const OUTLINE_MIN_CONTAINER_PX = 640;
/** Below this property-panel container width the two-column property grid stacks. */
export const PROPERTY_COMPACT_CONTAINER_PX = 520;
/** Viewport width at or below which the mobile toolbar search field takes a full row. */
export const MOBILE_TOOLBAR_MAX_WIDTH_PX = 639;
