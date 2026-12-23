import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  Palette,
  Download,
  Eye,
  Heart,
  Layers,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { hslToRgb, rgbToHex } from '@shared/tools/color/spaces'
import { t } from '../../../../lib/i18n'
import { useSession } from '../../../../store/session'
import { useUi } from '../../../../store/ui'
import { Button, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { parseHexInput } from '../lib/hex-input'
import { Tooltip } from '../../../../components/overlay'
import { ColorWheel } from '../components/ColorWheel'
import { ColorSlider } from '../components/ColorSlider'
import { EyedropperButton } from '../components/EyedropperButton'
import { HarmoniesPanel } from '../components/HarmoniesPanel'
import { ColorSpaceDisplay } from '../components/ColorSpaceDisplay'
import { useColorStudioStore } from '../store'
import { formatColorValues } from '../lib/color-format'

export function ColorStudioView() {
  const currentHex = useColorStudioStore((s) => s.currentHex)
  const colorSpaceValues = useColorStudioStore((s) => s.colorSpaceValues)
  const settings = useColorStudioStore((s) => s.settings)
  const setCurrentHex = useColorStudioStore((s) => s.setCurrentHex)
  const copyColor = useColorStudioStore((s) => s.copyColor)
  const addFavorite = useColorStudioStore((s) => s.addFavorite)
  const updateAppearance = useSession((s) => s.updateSettings)
  const openContrastModal = useColorStudioStore((s) => s.openContrastModal)
  const openTokenScaleModal = useColorStudioStore((s) => s.openTokenScaleModal)
  const openColorBlindnessModal = useColorStudioStore((s) => s.openColorBlindnessModal)
  const openExportPaletteModal = useColorStudioStore((s) => s.openExportPaletteModal)

  // The sliders rotate on the unrounded triple: rebuilding a hex from rounded HSL moved the channels the
  // reader did not touch, so a hue nudge changed the saturation and lightness too.
  const { h, s, l } = colorSpaceValues.hslExact

  const handleWheelChange = (newHue: number, newSat: number) => {
    const rgb = hslToRgb({ h: newHue, s: newSat, l })
    setCurrentHex(rgbToHex(rgb, true), 'picker')
  }

  const handleHueChange = (newHue: number) => {
    const rgb = hslToRgb({ h: newHue, s, l })
    setCurrentHex(rgbToHex(rgb, true), 'picker')
  }

  const handleSatChange = (newSat: number) => {
    const rgb = hslToRgb({ h, s: newSat, l })
    setCurrentHex(rgbToHex(rgb, true), 'picker')
  }

  const handleLightnessChange = (newLightness: number) => {
    const rgb = hslToRgb({ h, s, l: newLightness })
    setCurrentHex(rgbToHex(rgb, true), 'picker')
  }

  const handleRandomColor = () => {
    const randomHex =
      '#' +
      Math.floor(Math.random() * 16777215)
        .toString(16)
        .padStart(6, '0')
    setCurrentHex(randomHex, 'random')
  }

  // Slider gradients. The hue track is a fixed rainbow spectrum, not a themed surface: a design token would
  // make the slider show theme colours instead of the hues it actually selects.
  const hueGradient =
    'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)'
  const satGradient = `linear-gradient(to right, hsl(${h}, 0%, ${l}%), hsl(${h}, 100%, ${l}%))`
  const lightGradient = `linear-gradient(to right, #000000 0%, hsl(${h}, ${s}%, 50%) 50%, #ffffff 100%)`

  return (
    <div className="flex flex-col gap-6 w-full max-w-5xl mx-auto p-4 md:p-6 overflow-y-auto">
      {/* Studio Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <h2 className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">
            {t('tools.color.nav.studio')}
          </h2>
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)] mt-0.5">
            {t('tools.color.studio.seed_color')} {'· '} {t('tools.color.studio.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <EyedropperButton onPick={(hex) => setCurrentHex(hex, 'eyedropper')} />
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRandomColor}
            aria-label={t('tools.color.studio.random_color')}
          >
            <Sparkles size={14} />
            <span>{t('tools.color.studio.random_color')}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={openContrastModal}
            aria-label={t('tools.color.contrast.title')}
          >
            <ShieldCheck size={14} />
            <span>{t('tools.color.contrast.ratio')}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={openTokenScaleModal}
            aria-label={t('tools.color.token.title')}
          >
            <Layers size={14} />
            <span>{t('tools.color.studio.token_scale_btn')}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={openColorBlindnessModal}
            aria-label={t('tools.color.blindness.title')}
          >
            <Eye size={14} />
            <span>{t('tools.color.studio.cvd_btn')}</span>
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() =>
              openExportPaletteModal({
                title: t('tools.color.studio.palette_of', { hex: currentHex }),
                colors: [currentHex],
              })
            }
            aria-label={t('tools.color.export.title')}
          >
            <Download size={14} />
            <span>{t('tools.color.studio.export')}</span>
          </Button>
        </div>
      </div>

      {/* Main Color Picker Card */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 p-4 md:p-6 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] shadow-sm">
        {/* Left: 360 Color Wheel */}
        <div className="md:col-span-5 flex flex-col items-center justify-center p-2">
          <ColorWheel
            hue={h}
            saturation={s}
            lightness={l}
            size={220}
            onChange={handleWheelChange}
          />
        </div>

        {/* Right: Sliders & Seed Preview */}
        <div className="md:col-span-7 flex flex-col justify-between gap-4">
          {/* Color Preview & Hex Input Box */}
          <div className="flex items-center gap-3 p-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)]">
            <div
              style={{ backgroundColor: currentHex }}
              className="w-14 h-14 rounded-[var(--r-md)] border border-[var(--border-subtle)] shadow-inner shrink-0 transition-colors"
            />
            <div className="flex-1 min-w-0">
              <label className="block text-[length:var(--text-11)] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
                {t('tools.color.studio.seed_color')}
              </label>
              {/* Wraps on a phone: the 112px hex field plus three icon buttons measured 232px inside 203px at 420px. */}
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <HexField
                  value={currentHex}
                  onCommit={(hex) => setCurrentHex(hex, 'input')}
                />
                <Tooltip label={t('tools.color.studio.copy_all')}>
                  <IconButton
                    label={t('tools.color.studio.copy_all')}
                    size="sm"
                    onClick={() => {
                      const item = formatColorValues(colorSpaceValues, settings.defaultFormat)
                      copyColor(item.value, item.label)
                    }}
                  >
                    <Copy size={13} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('tools.color.studio.favorite')}>
                  <IconButton
                    label={t('tools.color.studio.favorite')}
                    size="sm"
                    onClick={() => addFavorite(currentHex)}
                  >
                    <Heart size={13} />
                  </IconButton>
                </Tooltip>
                <Tooltip label={t('tools.color.studio.apply_accent')}>
                  <IconButton
                    label={t('tools.color.studio.apply_accent')}
                    size="sm"
                    onClick={() => {
                      // The interface reads `--accent` from the cascade, so this writes the setting the same
                      // way the appearance panel does and lets the derivation make it readable.
                      updateAppearance({ appearance: { accent: 'custom', accentColor: currentHex } })
                      useUi.getState().toast({
                        title: t('tools.color.toast.accent_applied', { hex: currentHex }),
                        tone: 'success',
                      })
                    }}
                  >
                    <Palette size={13} />
                  </IconButton>
                </Tooltip>
              </div>
            </div>
          </div>

          {/* HSL Range Sliders */}
          <div className="flex flex-col gap-3">
            <ColorSlider
              label={t('tools.color.studio.hue')}
              value={h}
              min={0}
              max={360}
              unit="°"
              gradient={hueGradient}
              onChange={handleHueChange}
            />
            <ColorSlider
              label={t('tools.color.studio.saturation')}
              value={s}
              min={0}
              max={100}
              unit="%"
              gradient={satGradient}
              onChange={handleSatChange}
            />
            <ColorSlider
              label={t('tools.color.studio.lightness')}
              value={l}
              min={0}
              max={100}
              unit="%"
              gradient={lightGradient}
              onChange={handleLightnessChange}
            />
          </div>
        </div>
      </div>

      {/* Color Space Display */}
      <ColorSpaceDisplay spaces={colorSpaceValues} />

      {/* Harmonies Panel */}
      <HarmoniesPanel currentHex={currentHex} />
    </div>
  )
}

/**
 * The seed color's hex box.
 *
 * It used to be re-mounted on every committed color (`key={currentHex}`), which took the caret away the
 * moment the sixth digit landed and threw away anything half-typed. The draft now lives here and only
 * follows the store while the field is not being edited, and a value that is not a color says so instead
 * of being ignored.
 */
function HexField({ value, onCommit }: { value: string; onCommit: (hex: string) => void }) {
  const [draft, setDraft] = useState(() => value.toUpperCase())
  const editing = useRef(false)

  useEffect(() => {
    if (!editing.current) setDraft(value.toUpperCase())
  }, [value])

  const parsed = parseHexInput(draft)

  return (
    <span className="relative inline-flex flex-col">
      <Input
        value={draft}
        onFocus={() => {
          editing.current = true
        }}
        onBlur={() => {
          editing.current = false
          setDraft(value.toUpperCase())
        }}
        onChange={(e) => {
          const raw = e.target.value
          setDraft(raw)
          const next = parseHexInput(raw)
          if (next) onCommit(next)
        }}
        className="h-8 w-28 font-mono text-[length:var(--text-14)] font-semibold uppercase"
        maxLength={7}
        spellCheck={false}
        aria-label={t('tools.color.studio.hex_input_label')}
        aria-invalid={parsed === null || undefined}
      />
      {parsed === null && (
        <span
          role="status"
          className="absolute top-full mt-0.5 whitespace-nowrap text-[length:var(--text-10)] text-[var(--danger)]"
        >
          {t('tools.color.contrast.invalid')}
        </span>
      )}
    </span>
  )
}
