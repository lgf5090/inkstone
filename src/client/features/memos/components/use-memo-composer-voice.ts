import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { MemoPreferences } from '@shared/memos/types'
import { t, type MessageKey } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { memoAi, memoTranscriptionTarget } from '../ai-client'
import { memoErrorMessage, memoIsAbortError } from '../errors'
import type { MemoRecorderStatus } from '../use-memo-recorder'

type MemoRecorderHandle = {
  status: MemoRecorderStatus
  start: () => Promise<MessageKey | null>
  stop: () => Promise<File | null>
}

type MemoComposerVoiceOptions = {
  recorder: MemoRecorderHandle
  preferences: MemoPreferences
  transcribeAbort: MutableRefObject<AbortController | null>
  transcribing: boolean
  saving: boolean
  uploadPending: boolean
  mountedRef: MutableRefObject<boolean>
  appendSnippet: (snippet: string) => void
  setTranscribing: Dispatch<SetStateAction<boolean>>
}

export function useMemoComposerVoice(options: MemoComposerVoiceOptions) {
  const { recorder, preferences, transcribeAbort, transcribing, saving, uploadPending, mountedRef, appendSnippet, setTranscribing } = options

  const transcribeRecording = async (file: File): Promise<void> => {
    const controller = new AbortController()
    transcribeAbort.current = controller
    setTranscribing(true)
    try {
      const target = memoTranscriptionTarget(await memoAi.providers(controller.signal), {
        providerId: preferences.transcriptionProviderId,
        model: preferences.transcriptionModel,
      })
      if (!target) {
        useUi.getState().toast({
          title: t('memos.composer.voice_no_provider'),
          description: t('memos.composer.voice_no_provider_hint'),
          tone: 'warning',
        })
        return
      }
      const form = new FormData()
      form.set('file', file)
      form.set('providerId', target.providerId)
      form.set('model', target.model)
      if (preferences.transcriptionLanguage) form.set('language', preferences.transcriptionLanguage)
      if (preferences.transcriptionPrompt) form.set('prompt', preferences.transcriptionPrompt)
      const result = await memoAi.transcribe(form, controller.signal)
      if (controller.signal.aborted) return
      if (!result.text.trim()) {
        useUi.getState().toast({ title: t('memos.composer.voice_empty'), tone: 'warning' })
        return
      }
      appendSnippet(result.text)
      useUi.getState().toast({ title: t('memos.composer.voice_transcribed'), tone: 'success' })
    } catch (error) {
      if (memoIsAbortError(error) || controller.signal.aborted) return
      useUi.getState().toast({
        title: t('memos.composer.voice_failed'),
        description: memoErrorMessage(error),
        tone: 'danger',
      })
    } finally {
      if (transcribeAbort.current === controller) transcribeAbort.current = null
      if (mountedRef.current) setTranscribing(false)
    }
  }

  const toggleRecording = async (): Promise<void> => {
    if (recorder.status === 'recording') {
      const file = await recorder.stop()
      if (!mountedRef.current) return
      if (!file) {
        useUi.getState().toast({ title: t('memos.composer.voice_empty'), tone: 'warning' })
        return
      }
      await transcribeRecording(file)
      return
    }
    if (recorder.status !== 'idle' || saving || uploadPending || transcribing) return
    const refusal = await recorder.start()
    if (refusal && mountedRef.current) {
      useUi.getState().toast({ title: t(refusal), tone: 'warning' })
    }
  }

  return { toggleRecording }
}
