/**
 * Scene sound-field and custom preset library. Every control writes the local effects settings and
 * reuses the same same-origin WebAudio graph as the equalizer; labels stay descriptive rather than
 * borrowing third-party effect trademarks.
 */
import { useId, useRef, useState, type ReactElement } from 'react'
import { Download, Upload } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { Input, Select, SettingRow, Slider, Switch } from '../../../components/form'
import { cn } from '../../../lib/cn'
import { downloadBlobFile } from '../download-bundle'
import {
  EFFECTS_LIMITS,
  EFFECTS_SCENES,
  EffectsPresetError,
  effectsPresetsJson,
  parseEffectsPresetsJson,
  type EffectsPreset,
  type EffectsScene,
} from '../player/effects'
import { useMusicSettings } from '../store/settings'
import { musicText } from './labels'

const SCENE_KEYS: Record<EffectsScene | 'custom', import('./labels').MusicMessageKey> = {
  flat: 'music.fx.scene.flat',
  speaker: 'music.fx.scene.speaker',
  headphones: 'music.fx.scene.headphones',
  bluetooth: 'music.fx.scene.bluetooth',
  custom: 'music.fx.scene.custom',
}

export function EffectsPanel({ className }: { className?: string }): ReactElement {
  const effects = useMusicSettings((state) => state.local.effects)
  const setEffects = useMusicSettings((state) => state.setEffects)
  const presetId = useId()
  const nameId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [presetName, setPresetName] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const updateCustom = (patch: Partial<EffectsPreset>): void => {
    setEffects({
      preset: 'custom',
      custom: { ...effects.custom, ...patch, scene: 'custom' },
    })
  }

  const applySaved = (preset: EffectsPreset): void => {
    setEffects({ preset: 'custom', custom: { ...preset, scene: 'custom' } })
    setPresetName(preset.name)
  }

  const saveCustom = (): void => {
    const name = (presetName || effects.custom.name).trim().slice(0, EFFECTS_LIMITS.nameMax)
    if (!name || name === 'custom') {
      setError(musicText('music.fx.error.name'))
      return
    }
    const saved = {
      ...effects.custom,
      name,
      scene: 'custom' as const,
    }
    const nextSaved = [saved, ...effects.saved.filter((entry) => entry.name !== name)].slice(0, EFFECTS_LIMITS.savedMax)
    setEffects({ preset: 'custom', custom: saved, saved: nextSaved })
    setError(null)
    setMessage(musicText('music.fx.saved', { name }))
  }

  const exportPresets = (): void => {
    if (effects.saved.length === 0) {
      setError(musicText('music.fx.error.empty'))
      return
    }
    downloadBlobFile(
      new Blob([effectsPresetsJson(effects.saved)], { type: 'application/json;charset=utf-8' }),
      'music-effects-presets.json',
    )
    setError(null)
    setMessage(null)
  }

  const importFile = async (file: File | undefined): Promise<void> => {
    if (fileInput.current) fileInput.current.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const imported = parseEffectsPresetsJson(text)
      const merged = [...imported, ...effects.saved]
        .filter((entry, index, list) => list.findIndex((other) => other.name === entry.name) === index)
        .slice(0, EFFECTS_LIMITS.savedMax)
      setEffects({ saved: merged })
      setError(null)
      setMessage(musicText('music.fx.imported', { count: imported.length }))
    } catch (reason) {
      setError(musicText('music.fx.error.import', {
        detail: reason instanceof EffectsPresetError ? reason.message : String(reason),
      }))
    }
  }

  return (
    <section
      aria-label={musicText('music.fx.title')}
      className={cn('flex flex-col gap-3', className)}
    >
      <header className="flex items-center justify-end gap-3">
        <span className="flex items-center gap-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
          {musicText('music.fx.enabled')}
          <Switch
            checked={effects.enabled}
            label={musicText('music.fx.enabled')}
            onChange={(enabled) => setEffects({ enabled })}
          />
        </span>
      </header>
      <p role="note" className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
        {musicText('music.fx.honest_note')}
      </p>

      <SettingRow title={musicText('music.fx.scene')} controlId={presetId}>
        <Select
          id={presetId}
          value={effects.preset}
          onChange={(event) => setEffects({ preset: event.target.value as EffectsScene | 'custom' })}
        >
          {EFFECTS_SCENES.map((scene) => (
            <option key={scene} value={scene}>{musicText(SCENE_KEYS[scene])}</option>
          ))}
          <option value="custom">{musicText(SCENE_KEYS.custom)}</option>
        </Select>
      </SettingRow>

      <Slider
        label={musicText('music.fx.reverb')}
        min={0}
        max={100}
        step={5}
        value={Math.round(effects.custom.reverb * 100)}
        suffix="%"
        onChange={(value) => updateCustom({ reverb: value / 100 })}
      />
      <Slider
        label={musicText('music.fx.bass')}
        min={EFFECTS_LIMITS.boostMin}
        max={EFFECTS_LIMITS.boostMax}
        step={0.5}
        value={effects.custom.bassBoost}
        suffix=" dB"
        onChange={(value) => updateCustom({ bassBoost: value })}
      />
      <Slider
        label={musicText('music.fx.vocal')}
        min={EFFECTS_LIMITS.boostMin}
        max={EFFECTS_LIMITS.boostMax}
        step={0.5}
        value={effects.custom.vocalBoost}
        suffix=" dB"
        onChange={(value) => updateCustom({ vocalBoost: value })}
      />
      <SettingRow title={musicText('music.fx.soft_clip')} description={musicText('music.fx.soft_clip_hint')}>
        <Switch
          checked={effects.custom.softClip}
          label={musicText('music.fx.soft_clip')}
          onChange={(softClip) => updateCustom({ softClip })}
        />
      </SettingRow>
      <SettingRow
        title={musicText('music.fx.vocal_removal')}
        description={musicText('music.fx.vocal_removal_hint')}
      >
        <Switch
          checked={effects.vocalRemoval}
          label={musicText('music.fx.vocal_removal')}
          onChange={(vocalRemoval) => setEffects({ vocalRemoval })}
        />
      </SettingRow>

      <SettingRow title={musicText('music.fx.custom_name')} controlId={nameId}>
        <Input
          id={nameId}
          aria-label={musicText('music.fx.custom_name')}
          value={presetName}
          maxLength={EFFECTS_LIMITS.nameMax}
          placeholder={effects.custom.name === 'custom' ? musicText('music.fx.custom_name_placeholder') : effects.custom.name}
          onChange={(event) => setPresetName(event.target.value)}
        />
      </SettingRow>
      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <Button size="sm" variant="secondary" onClick={saveCustom}>
          {musicText('music.fx.save')}
        </Button>
        <Button size="sm" variant="ghost" icon={<Download size={13} />} onClick={exportPresets}>
          {musicText('music.fx.export')}
        </Button>
        <Button size="sm" variant="ghost" icon={<Upload size={13} />} onClick={() => fileInput.current?.click()}>
          {musicText('music.fx.import')}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          aria-label={musicText('music.fx.import_label')}
          hidden
          onChange={(event) => { void importFile(event.target.files?.[0]) }}
        />
      </div>
      {message && <p role="status" className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{message}</p>}
      {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}

      {effects.saved.length > 0 && (
        <ul className="flex flex-col gap-[var(--sp-1)]" aria-label={musicText('music.fx.saved_list')}>
          {effects.saved.map((preset) => (
            <li key={preset.name} className="flex items-center justify-between gap-[var(--sp-2)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-[var(--sp-2)] py-[var(--sp-1)]">
              <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{preset.name}</span>
              <div className="flex items-center gap-[var(--sp-1)]">
                <Button size="sm" variant="ghost" onClick={() => applySaved(preset)}>
                  {musicText('music.fx.apply')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEffects({ saved: effects.saved.filter((entry) => entry.name !== preset.name) })}
                >
                  {musicText('music.fx.delete')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        {musicText('music.fx.output_hint')}
      </p>
    </section>
  )
}
