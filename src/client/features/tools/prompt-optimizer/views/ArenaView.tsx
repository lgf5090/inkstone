/**
 * The arena: one prompt, several models, side-by-side answers.
 */

import { useEffect, useRef, useState } from 'react'
import { Download, Play, Plus, RefreshCw, Save, Square, Trash2 } from 'lucide-react'
import { Badge, Button, IconButton, Spinner } from '../../../../components/primitives'
import { Field, Textarea } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import type { ArenaContestant, ArenaResult, ArenaState } from '@shared/tools/prompt-optimizer/types'
import { promptOptimizerApi } from '../api'
import { errorText, usePromptOptimizerStore } from '../store'

function emptyResult(contestant: ArenaContestant, prompt: string, startedAt: number): ArenaResult {
  return {
    runId: contestant.id,
    fingerprint: `${contestant.kind}:${contestant.modelId}`,
    prompt,
    model: contestant,
    status: 'running',
    output: { result: '', reasoning: '', status: 'streaming' },
    images: [],
    startedAt,
    durationMs: 0,
  }
}

export function ArenaView() {
  const models = usePromptOptimizerStore((s) => s.models)
  const refreshImages = usePromptOptimizerStore((s) => s.refreshImages)
  const [prompt, setPrompt] = useState('')
  const [contestants, setContestants] = useState<ArenaContestant[]>([
    { id: 'a1', kind: 'text', modelId: '' },
    { id: 'a2', kind: 'text', modelId: '' },
  ])
  const [results, setResults] = useState<Record<string, ArenaResult>>({})
  const [running, setRunning] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [loadError, setLoadError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  const downloadResult = async (result: ArenaResult) => {
    try {
      let blob: Blob
      let filename = `arena-${result.model.modelId || result.runId}`
      if (result.images.length) {
        const response = await fetch(`/api/tools/prompt-optimizer/assets/${encodeURIComponent(result.images[0]!.id)}`)
        if (!response.ok) throw new Error(t('tools.prompt_optimizer.arena.download_failed'))
        blob = await response.blob()
        filename += '.png'
      } else {
        blob = new Blob([result.output.result], { type: 'text/plain;charset=utf-8' })
        filename += '.txt'
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      useUiStore.getState().toast(errorText(error), 'error')
    }
  }

  const saveResultAsset = async (result: ArenaResult) => {
    await refreshImages()
    useUiStore.getState().toast(result.images.length ? t('tools.prompt_optimizer.arena.saved_asset') : t('tools.prompt_optimizer.arena.saved_text'), 'success')
  }

  const loadArena = async () => {
    setLoadError('')
    try {
      const state = await promptOptimizerApi.arena()
      if (state) {
        setPrompt(state.prompt)
        setContestants(state.contestants)
        setResults(state.results)
      }
      setDirty(false)
    } catch (error) {
      setLoadError(errorText(error))
      useUiStore.getState().toast(errorText(error), 'error')
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    void loadArena()
  }, [])

  useEffect(() => {
    if (!loaded) return
    setContestants((current) => current.map((contestant, index) => {
      if (contestant.modelId) return contestant
      const pool = contestant.kind === 'image' ? models.image : models.text
      return { ...contestant, modelId: pool[index % Math.max(1, pool.length)]?.id || '' }
    }))
  }, [models.text, models.image, loaded])

  const snapshot = (next?: { prompt?: string; contestants?: ArenaContestant[]; results?: Record<string, ArenaResult> }): ArenaState => ({
    schemaVersion: 1,
    prompt: next?.prompt ?? prompt,
    images: [],
    contestants: next?.contestants ?? contestants,
    results: (next?.results ?? results) as unknown as ArenaState['results'],
    lastActiveAt: Date.now(),
  })

  useEffect(() => {
    if (!loaded || !dirty) return
    const timer = setTimeout(() => {
      void promptOptimizerApi.saveArena({
        schemaVersion: 1,
        prompt,
        images: [],
        contestants,
        results: results as unknown as ArenaState['results'],
        lastActiveAt: Date.now(),
      }).then(() => {
        setDirty(false)
      }).catch(() => {
        useUiStore.getState().toast(t('tools.prompt_optimizer.arena.save_failed'), 'error')
      })
    }, 800)
    return () => clearTimeout(timer)
  }, [loaded, dirty, prompt, contestants, results])

  const persist = async (next: ArenaState) => {
    try {
      await promptOptimizerApi.saveArena(next)
      return true
    } catch {
      useUiStore.getState().toast(t('tools.prompt_optimizer.arena.save_failed'), 'error')
      return false
    }
  }

  const run = async () => {
    if (!prompt.trim() || !contestants.length) return
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    const started = Date.now()
    const pending: Record<string, ArenaResult> = {}
    for (const contestant of contestants) {
      pending[contestant.id] = emptyResult(contestant, prompt, started)
    }
    setResults(pending)
    const state = usePromptOptimizerStore.getState()
    const draft = state.drafts[state.workspace]
    const images = draft.imageIds
      .map((id) => state.images.find((asset) => asset.id === id))
      .filter((asset): asset is NonNullable<typeof asset> => Boolean(asset))
      .map((asset) => ({ id: asset.id, mime: asset.mime, bytes: asset.bytes, width: asset.width, height: asset.height }))
    const tools = draft.tools
    await Promise.all(contestants.map(async (contestant) => {
      const base = pending[contestant.id]!
      try {
        if (contestant.kind === 'image') {
          const asset = await promptOptimizerApi.generateImage(prompt, undefined, contestant.modelId)
          if (controller.signal.aborted) return
          setResults((current) => ({
            ...current,
            [contestant.id]: {
              ...base,
              status: 'success',
              output: { result: asset.prompt || prompt, reasoning: '', status: 'complete' },
              images: [{ id: asset.id, mime: asset.mime, bytes: asset.bytes, width: asset.width, height: asset.height }],
              durationMs: Date.now() - started,
            },
          }))
          return
        }
        const result = await promptOptimizerApi.test({
          system: '',
          user: prompt,
          modelId: contestant.modelId,
          ...(images.length ? { images } : {}),
          ...(tools.length ? { tools } : {}),
        }, controller.signal)
        if (controller.signal.aborted) return
        setResults((current) => ({
          ...current,
          [contestant.id]: {
            ...base,
            status: 'success',
            output: { result: result.text, reasoning: result.reasoning, status: 'complete' },
            durationMs: Date.now() - started,
          },
        }))
      } catch (error) {
        if (controller.signal.aborted) return
        setResults((current) => ({
          ...current,
          [contestant.id]: {
            ...base,
            status: 'error',
            output: { result: '', reasoning: '', status: 'failed' },
            error: errorText(error) || t('tools.prompt_optimizer.arena.failed'),
            durationMs: Date.now() - started,
          },
        }))
      }
    }))
    if (abortRef.current === controller) abortRef.current = null
    setRunning(false)
    if (!controller.signal.aborted) setDirty(true)
  }

  const stop = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setRunning(false)
    setResults((current) => Object.fromEntries(Object.entries(current).map(([id, result]) => [
      id,
      result.status === 'running'
        ? { ...result, status: 'cancelled' as const, output: { ...result.output, status: 'cancelled' as const }, durationMs: Date.now() - result.startedAt }
        : result,
    ])))
    setDirty(true)
  }

  const addContestant = () => {
    const kind = models.text.length || !models.image.length ? 'text' : 'image'
    const pool = kind === 'image' ? models.image : models.text
    setContestants((current) => [...current, { id: `a${Date.now().toString(36)}`, kind, modelId: pool[0]?.id ?? '' }])
    setDirty(true)
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-4">
      <header className="mb-4">
        <h1 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.arena.title')}
        </h1>
        <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('tools.prompt_optimizer.arena.subtitle')}
        </p>
      </header>

      {loadError && (
        <div role="alert" className="mb-3 flex items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-danger)]">
          <span>{loadError}</span>
          <Button variant="ghost" size="sm" onClick={() => void loadArena()}>
            <RefreshCw size={12} />
            {t('tools.prompt_optimizer.common.reload')}
          </Button>
        </div>
      )}

      <Field label={t('tools.prompt_optimizer.arena.prompt')} hint={!prompt.trim() ? t('tools.prompt_optimizer.arena.empty') : undefined}>
        <Textarea
          value={prompt}
          rows={6}
          onChange={(event) => { setPrompt(event.target.value); setDirty(true) }}
          className="w-full font-mono text-[length:var(--text-13)]"
        />
      </Field>

      <div className="mt-3 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.prompt_optimizer.arena.contestants')}
          </span>
          <Button variant="ghost" size="sm" onClick={addContestant} disabled={contestants.length >= 6}>
            <Plus size={13} />
            {t('tools.prompt_optimizer.arena.add_contestant')}
          </Button>
        </div>
        {contestants.map((contestant) => {
          const pool = contestant.kind === 'image' ? models.image : models.text
          const options = pool.map((model) => ({ value: model.id, label: model.label || model.model }))
          return (
            <div key={contestant.id} className="flex flex-wrap items-center gap-2">
              <SelectMenu
                label={t('tools.prompt_optimizer.arena.kind')}
                value={contestant.kind}
                options={[
                  { value: 'text', label: t('tools.prompt_optimizer.arena.kind_text') },
                  { value: 'image', label: t('tools.prompt_optimizer.arena.kind_image') },
                ]}
                onChange={(kind) => {
                  const nextKind = kind === 'image' ? 'image' : 'text'
                  const nextPool = nextKind === 'image' ? models.image : models.text
                  setContestants((current) => current.map((entry) => entry.id === contestant.id
                    ? { ...entry, kind: nextKind, modelId: nextPool[0]?.id ?? '' }
                    : entry))
                  setDirty(true)
                }}
                width={120}
                size="sm"
              />
              <SelectMenu
                label={t('tools.prompt_optimizer.workspace.model')}
                value={contestant.modelId}
                options={options.length ? options : [{ value: '', label: t('tools.prompt_optimizer.arena.no_model') }]}
                onChange={(modelId) => {
                  setContestants((current) => current.map((entry) => entry.id === contestant.id ? { ...entry, modelId } : entry))
                  setDirty(true)
                }}
                width={260}
              />
              <IconButton
                label={t('tools.prompt_optimizer.common.delete')}
                size="sm"
                disabled={contestants.length <= 1}
                onClick={() => {
                  setContestants((current) => current.filter((entry) => entry.id !== contestant.id))
                  setDirty(true)
                }}
              >
                <Trash2 size={13} />
              </IconButton>
            </div>
          )
        })}
        {!models.image.length && (
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.arena.image_disabled')}
          </p>
        )}
      </div>

      <div className="mt-3 flex items-center gap-2">
        <Button
          variant="primary"
          loading={running}
          disabled={!prompt.trim() || !contestants.some((contestant) => contestant.modelId) || running}
          onClick={() => void run()}
        >
          <Play size={14} />
          {running ? t('tools.prompt_optimizer.arena.running') : t('tools.prompt_optimizer.arena.run')}
        </Button>
        {running && (
          <Button variant="secondary" size="md" onClick={stop}>
            <Square size={13} />
            {t('tools.prompt_optimizer.arena.stop')}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => {
          setResults({})
          setDirty(true)
          void persist(snapshot({ results: {} }))
        }}>
          {t('tools.prompt_optimizer.workspace.clear')}
        </Button>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {contestants.map((contestant) => {
          const result = results[contestant.id]
          const pool = contestant.kind === 'image' ? models.image : models.text
          return (
            <div key={contestant.id} className="flex min-h-[160px] flex-col rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="mb-2 flex items-center gap-2">
                <Badge tone={result?.status === 'error' ? 'danger' : result?.status === 'success' ? 'success' : 'neutral'}>
                  {pool.find((model) => model.id === contestant.modelId)?.label || contestant.modelId}
                </Badge>
                {result && result.status === 'success' && (
                  <>
                    <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {t('tools.prompt_optimizer.arena.duration').replace('{ms}', String(result.durationMs))}
                    </span>
                    <div className="ml-auto flex items-center gap-0.5">
                      <IconButton label={t('tools.prompt_optimizer.arena.download')} size="xs" onClick={() => void downloadResult(result)}>
                        <Download size={12} />
                      </IconButton>
                      <IconButton label={t('tools.prompt_optimizer.arena.save_asset')} size="xs" onClick={() => void saveResultAsset(result)}>
                        <Save size={12} />
                      </IconButton>
                    </div>
                  </>
                )}
              </div>
              {result?.status === 'running' ? (
                <div className="flex flex-1 items-center justify-center"><Spinner size={16} /></div>
              ) : result?.status === 'cancelled' ? (
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.arena.cancelled')}</p>
              ) : result?.status === 'error' ? (
                <p className="text-[length:var(--text-12)] text-[var(--danger)]">{t('tools.prompt_optimizer.arena.failed')}: {result.error}</p>
              ) : result?.images.length ? (
                <div className="flex flex-1 flex-col gap-2">
                  {result.images.map((image) => (
                    <img
                      key={image.id}
                      src={`/api/tools/prompt-optimizer/assets/${encodeURIComponent(image.id)}`}
                      alt={result.prompt}
                      className="max-h-64 w-full rounded-[var(--r-sm)] object-contain"
                    />
                  ))}
                </div>
              ) : (
                <pre className="flex-1 overflow-auto whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-secondary)]">
                  {result?.output.result || t('tools.prompt_optimizer.test.no_output')}
                </pre>
              )}
            </div>
          )
        })}
      </div>

      <div className="mt-3 flex justify-end">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void persist(snapshot()).then((ok) => { if (ok) setDirty(false) })
          }}
        >
          {t('tools.prompt_optimizer.common.save')}
        </Button>
      </div>
    </div>
  )
}