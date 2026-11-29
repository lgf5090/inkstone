import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { musicText } from './labels'

export function CloudTrackMoveDialog({
  track,
  open,
  currentPath,
  onClose,
  onMove,
}: {
  track: MusicTrack | null
  open: boolean
  currentPath: string
  onClose: () => void
  onMove: (toPath: string) => Promise<void>
}): ReactElement {
  const fieldId = useId()
  const [destination, setDestination] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setDestination(currentPath)
    setError(null)
  }, [open, currentPath, track?.id])

  const close = (): void => {
    if (!busy) onClose()
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!track || busy) return
    const next = destination.trim()
    if (!next) {
      setError(musicText('music.cloud.move_required'))
      return
    }
    if (next === currentPath) {
      setError(musicText('music.cloud.move_same_path'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onMove(next)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={musicText('music.cloud.move_title')}
      description={musicText('music.cloud.move_description')}
      width={520}
      dismissible={!busy}
    >
      <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void submit(event) }}>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.cloud.move_current')}
          </span>
          <p className="break-all rounded-[var(--r-sm)] bg-[var(--bg-raised)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {currentPath || '/'}
          </p>
        </div>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={fieldId} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.cloud.move_destination')}
          </label>
          <Input
            id={fieldId}
            value={destination}
            maxLength={1024}
            autoFocus
            disabled={busy}
            onChange={(event) => setDestination(event.target.value)}
          />
        </div>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        <div className="flex justify-end gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={close}>
            {musicText('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" type="submit" loading={busy}>
            {musicText('music.cloud.move_submit')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
