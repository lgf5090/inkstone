/**
 * Speech-to-text through Cloudflare's Whisper model.
 *
 * The browser reads the file as a data URL and sends only the base64 payload; the server owns the
 * upstream request shape and the daily-neuron accounting.
 */
import { useRef, useState, type ChangeEvent } from 'react'
import { Button } from '../../../../components/primitives'
import { Field, Input, Textarea } from '../../../../components/form'
import { t as uiT } from '../../../../lib/i18n'
import { cfErrorText } from '../../api/client'
import { aiApi, type AiTranscriptionResponse } from '../../api/ai'
import { useCfT } from '../../i18n'
import { CopyButton } from '../../components/CopyButton'
import { AiError, AiPanel } from './AiPanel'

const MAX_BYTES = 25 * 1024 * 1024

export function TranscribeTab() {
  const t = useCfT()
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [audio, setAudio] = useState('')
  const [language, setLanguage] = useState('')
  const [result, setResult] = useState<AiTranscriptionResponse | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')

  function onFileChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|ogg|webm|flac)$/i.test(file.name)) {
      setError(t('cloudflare.ai_transcribe.invalid_type'))
      return
    }
    if (file.size > MAX_BYTES) {
      setError(t('cloudflare.ai_transcribe.too_large'))
      return
    }
    setError('')
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === 'string' ? reader.result : ''
      setAudio(value.includes(',') ? value.slice(value.indexOf(',') + 1) : '')
    }
    reader.onerror = () => setError(t('cloudflare.ai_transcribe.read_failed'))
    reader.readAsDataURL(file)
  }

  async function transcribe(): Promise<void> {
    if (!audio || running) return
    setRunning(true)
    setError('')
    try {
      setResult(await aiApi.transcribe({
        audio,
        ...(language.trim() ? { language: language.trim() } : {}),
      }))
    } catch (failure) {
      setError(cfErrorText(failure))
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="space-y-3">
      <AiPanel
        title={t('cloudflare.ai_transcribe.title')}
        actions={(
          <Button size="sm" variant="primary" loading={running} disabled={!audio} onClick={() => void transcribe()}>
            {t('cloudflare.ai_transcribe.start')}
          </Button>
        )}
      >
        <div className="space-y-3">
          <Field label={t('cloudflare.ai_transcribe.audio')} hint={t('cloudflare.ai_transcribe.audio_hint')}>
            <Input
              ref={fileRef}
              type="file"
              accept="audio/*"
              onChange={onFileChange}
              className="cursor-pointer text-[length:var(--text-11-5)]"
            />
          </Field>
          {fileName ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{fileName}</p> : null}
          <Field label={t('cloudflare.ai_transcribe.language')} hint={t('cloudflare.ai_transcribe.language_hint')}>
            <Input value={language} onChange={(event) => setLanguage(event.target.value)} placeholder="zh" maxLength={16} />
          </Field>
          {error ? <AiError message={error} /> : null}
        </div>
      </AiPanel>

      {result ? (
        <AiPanel
          title={t('cloudflare.ai_transcribe.result')}
          actions={<CopyButton text={result.text} label={uiT('common.copy')} />}
        >
          <div className="space-y-2">
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
              {t('cloudflare.ai_transcribe.words', { count: result.words.length })} · {result.model}
            </p>
            <Textarea readOnly value={result.text} rows={8} />
          </div>
        </AiPanel>
      ) : null}
    </div>
  )
}
