import { useState, type ReactElement } from 'react'
import { Mic } from 'lucide-react'
import { Modal } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import { Segmented, Slider, Switch } from '../../../components/form'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { MUSIC_RATE_RANGE, useMusicSettings } from '../store/settings'
import { useLyricOffset } from '../lyrics/offset'
import { EqPanel } from './EqPanel'
import { EffectsPanel } from './EffectsPanel'
import { AccompanimentPanel } from './AccompanimentPanel'
import { SleepTimer } from './SleepTimer'
import { SourcePicker } from './SourcePicker'
import { LyricMatchDialog } from './LyricMatchDialog'
import { RecognizeMusicDialog } from './RecognizeMusicDialog'
import { LyricOffsetControls } from './LyricLineParts'
import { musicText } from './labels'

type ToolboxTab = 'eq' | 'effects' | 'accompaniment' | 'rate' | 'lyrics'
const TOOLBOX_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

export function MusicToolboxDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement {
  const [tab, setTab] = useState<ToolboxTab>('eq')
  const [matchOpen, setMatchOpen] = useState(false)
  const [recognizeOpen, setRecognizeOpen] = useState(false)
  const track = useMusicPlayer(selectCurrentTrack)
  const rate = useMusicSettings((state) => state.local.rate)
  const setRate = useMusicSettings((state) => state.setRate)
  const server = useMusicSettings((state) => state.server)
  const serverLoaded = useMusicSettings((state) => state.serverLoaded)
  const saveServer = useMusicSettings((state) => state.saveServer)
  const [offset, setOffset] = useLyricOffset(track ?? null)

  return (
    <>
      <Modal open={open} onClose={onClose} title={musicText('music.toolbox.title')} width={560}>
        <div className="flex flex-col gap-[var(--sp-3)]">
          <Segmented
            value={tab}
            options={[
              { value: 'eq', label: musicText('music.panel.eq') },
              { value: 'effects', label: musicText('music.fx.title') },
              { value: 'accompaniment', label: musicText('music.accompaniment.tab') },
              { value: 'rate', label: musicText('music.toolbox.tab_rate') },
              { value: 'lyrics', label: musicText('music.playbar.lyrics') },
            ]}
            onChange={(next: ToolboxTab) => setTab(next)}
            label={musicText('music.toolbox.title')}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              icon={<Mic size={14} />}
              title={musicText('music.recognize.ambient_only')}
              aria-description={musicText('music.recognize.humming_unavailable')}
              onClick={() => setRecognizeOpen(true)}
            >
              {musicText('music.recognize.open')}
            </Button>
          </div>
          {tab === 'eq' && <EqPanel />}
          {tab === 'effects' && <EffectsPanel />}
          {tab === 'accompaniment' && <AccompanimentPanel />}
          {tab === 'rate' && (
            <div className="flex flex-col gap-[var(--sp-4)]">
              <Slider
                label={musicText('music.toolbox.rate_slider')}
                min={MUSIC_RATE_RANGE.min}
                max={MUSIC_RATE_RANGE.max}
                step={MUSIC_RATE_RANGE.step}
                value={rate}
                suffix="×"
                valueText={`${rate.toFixed(2)}×`}
                immediate
                onChange={(next) => setRate(next)}
              />
              <div className="flex flex-wrap items-center gap-[var(--sp-2)]" role="group" aria-label={musicText('music.toolbox.tab_rate')}>
                {TOOLBOX_RATES.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={Math.abs(rate - value) < 0.001 ? 'primary' : 'secondary'}
                    aria-pressed={Math.abs(rate - value) < 0.001}
                    onClick={() => setRate(value)}
                  >
                    {value}×
                  </Button>
                ))}
                <Button size="sm" variant="ghost" onClick={() => setRate(1)}>
                  {musicText('music.toolbox.rate_reset')}
                </Button>
              </div>
              <SleepTimer />
              <SourcePicker />
            </div>
          )}
          {tab === 'lyrics' && (
            <div className="flex flex-col gap-[var(--sp-3)]">
              <LyricOffsetControls offset={offset} onChange={setOffset} />
              <Button size="sm" variant="secondary" disabled={!track} onClick={() => setMatchOpen(true)}>
                {musicText('music.lyrics.match')}
              </Button>
              <div className="flex flex-col gap-[var(--sp-2)] border-t border-[var(--border-subtle)] pt-[var(--sp-3)]">
                <div className="flex items-center justify-between gap-[var(--sp-2)]">
                  <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{musicText('music.settings.download_include_lyrics')}</span>
                  <Switch checked={server.downloadIncludeLyrics ?? false} disabled={!serverLoaded} onChange={(downloadIncludeLyrics) => void saveServer({ downloadIncludeLyrics })} label={musicText('music.settings.download_include_lyrics')} />
                </div>
                <div className="flex items-center justify-between gap-[var(--sp-2)]">
                  <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{musicText('music.settings.download_include_cover')}</span>
                  <Switch checked={server.downloadIncludeCover ?? false} disabled={!serverLoaded} onChange={(downloadIncludeCover) => void saveServer({ downloadIncludeCover })} label={musicText('music.settings.download_include_cover')} />
                </div>
                <div className="flex items-center justify-between gap-[var(--sp-2)]">
                  <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{musicText('music.settings.download_zip_bundle')}</span>
                  <Switch checked={server.downloadZipBundle ?? false} disabled={!serverLoaded} onChange={(downloadZipBundle) => void saveServer({ downloadZipBundle })} label={musicText('music.settings.download_zip_bundle')} />
                </div>
              </div>
            </div>
          )}
        </div>
      </Modal>
      {track && (
        <LyricMatchDialog
          trackId={track.id}
          kind={track.kind}
          provider={track.provider}
          open={matchOpen}
          onClose={() => setMatchOpen(false)}
          onChanged={() => {}}
        />
      )}
      <RecognizeMusicDialog open={recognizeOpen} onClose={() => setRecognizeOpen(false)} />
    </>
  )
}
