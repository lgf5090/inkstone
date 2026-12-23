import { lazy, Suspense, useEffect } from 'react'
import { LoadingBlock } from '../../../components/feedback'
import { useToolsStore } from '../store'
import { useColorStudioStore } from './store'
import { ColorStudioView } from './views/ColorStudioView'

/**
 * One chunk per view, because only one view is on screen.
 *
 * All ten used to be static imports, so opening the studio also parsed the four preset families, the
 * ColorHunt data, the two traditional-colour dictionaries and the image quantizer — 80 KB of source that
 * the first screen never touches. The studio stays eager because it is where the tool opens; a lazy studio
 * would show a spinner instead of a colour wheel.
 */
const ColorSpaceAlgorithmView = lazy(() => import('./views/ColorSpaceAlgorithmView').then((m) => ({ default: m.ColorSpaceAlgorithmView })))
const AiPaletteView = lazy(() => import('./views/AiPaletteView').then((m) => ({ default: m.AiPaletteView })))
const UiPaletteView = lazy(() => import('./views/UiPaletteView').then((m) => ({ default: m.UiPaletteView })))
const ImagePaletteView = lazy(() => import('./views/ImagePaletteView').then((m) => ({ default: m.ImagePaletteView })))
const TraditionalColorView = lazy(() => import('./views/TraditionalColorView').then((m) => ({ default: m.TraditionalColorView })))
const GradientStudioView = lazy(() => import('./views/GradientStudioView').then((m) => ({ default: m.GradientStudioView })))
const ColorHuntPalettesView = lazy(() => import('./views/ColorHuntPalettesView').then((m) => ({ default: m.ColorHuntPalettesView })))
const FavoritesView = lazy(() => import('./views/FavoritesView').then((m) => ({ default: m.FavoritesView })))
const ColorSettingsView = lazy(() => import('./views/ColorSettingsView').then((m) => ({ default: m.ColorSettingsView })))
// The export dialog carries eleven format builders; it loads on first open instead of with the studio.
const ExportPaletteModal = lazy(() =>
  import('./components/modals/ExportPaletteModal').then((m) => ({ default: m.ExportPaletteModal })),
)

// Global Modals
import { ContrastCheckerModal } from './components/modals/ContrastCheckerModal'
import { TokenScaleModal } from './components/modals/TokenScaleModal'
import { ColorBlindnessModal } from './components/modals/ColorBlindnessModal'
import { CreateCustomPaletteModal } from './components/modals/CreateCustomPaletteModal'

/**
 * Exhaustiveness guard for the view switch: adding a `ColorNavView` without a case fails the type check,
 * and an impossible runtime value fails loudly instead of silently showing the studio.
 */
function assertNever(value: never): never {
  throw new Error(`Unhandled color view: ${String(value)}`)
}

export function ColorApp() {
  const activeColorView = useToolsStore((s) => s.activeColorView)
  const isExportPaletteModalOpen = useColorStudioStore((s) => s.isExportPaletteModalOpen)

  const fetchSettings = useColorStudioStore((s) => s.fetchSettings)

  // Settings drive every view, so they load with the app. The saved collection belongs to the favourites
  // panel: it asks for it when the panel opens, so mounting the app no longer reads three lists nobody
  // is looking at yet.
  useEffect(() => {
    fetchSettings()
  }, [fetchSettings])

  const renderActiveView = () => {
    switch (activeColorView) {
      case 'studio':
        return <ColorStudioView />
      case 'algorithm':
        return <ColorSpaceAlgorithmView />
      case 'ai_palette':
        return <AiPaletteView />
      case 'ui_palettes':
        return <UiPaletteView />
      case 'image_palette':
        return <ImagePaletteView />
      case 'traditional':
        return <TraditionalColorView />
      case 'gradient':
        return <GradientStudioView />
      case 'color_hunt':
        return <ColorHuntPalettesView />
      case 'favorites':
        return <FavoritesView />
      case 'settings':
        return <ColorSettingsView />
      default:
        return assertNever(activeColorView)
    }
  }

  return (
    <div
      data-testid="color-app-root"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {/* Active Sub-view */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <Suspense fallback={<LoadingBlock />}>{renderActiveView()}</Suspense>
      </div>

      {/* Global Modals */}
      <ContrastCheckerModal />
      <TokenScaleModal />
      <ColorBlindnessModal />
      <CreateCustomPaletteModal />
      {isExportPaletteModalOpen && (
        <Suspense fallback={null}>
          <ExportPaletteModal />
        </Suspense>
      )}
    </div>
  )
}
