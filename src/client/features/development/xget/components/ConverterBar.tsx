import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Download, ExternalLink, Link2, RotateCcw, SquareTerminal, Zap } from 'lucide-react'
import { xgetPathPrefix } from '@shared/development/xget/catalog'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { copyText } from '../../../../lib/clipboard'
import { isImeComposing } from '../../../../lib/ime'
import { Button, buttonClass } from '../../../../components/primitives'
import { Input, Textarea } from '../../../../components/form'
import { useUiStore } from '../../../../lib/ui-store'
import { xgetApi, describeXgetError } from '../api'
import {
  batchRowsToCsv,
  buildCommands,
  convertBatch,
  convertUrl,
  proxyPathFromUpstreamUrl,
  type DetectedProxyUrl,
  type DetectedUrl,
} from '../utils/commands'
import { PlatformBadge } from './PlatformBadge'
import { PlatformIcon } from './PlatformIcon'
import type { XgetHistoryItem } from '../lib/history'

const EXAMPLE_URL = 'https://github.com/microsoft/vscode/archive/refs/heads/main.zip'

interface ConverterBarProps {
  proxyBase: string
  hasProxyToken?: boolean
  readOnly?: boolean
  canProbe?: boolean
  input: string
  onInputChange: (value: string) => void
  convertSignal: number
  onHistory: (item: XgetHistoryItem) => void
}

export function ConverterBar({
  proxyBase,
  hasProxyToken = false,
  readOnly = false,
  canProbe = true,
  input,
  onInputChange,
  convertSignal,
  onHistory,
}: ConverterBarProps) {
  const [detected, setDetected] = useState<DetectedUrl | null>(null)
  const [reversed, setReversed] = useState<DetectedProxyUrl | null>(null)
  const [converted, setConverted] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [batchMode, setBatchMode] = useState(false)
  const [batchInput, setBatchInput] = useState('')
  const [copiedKey, setCopiedKey] = useState('')
  const inputRef = useRef(input)
  inputRef.current = input
  const debounceRef = useRef<number | null>(null)
  const historyTimerRef = useRef<number | null>(null)
  const onHistoryRef = useRef(onHistory)
  onHistoryRef.current = onHistory
  const copyTimerRef = useRef<number | null>(null)
  const testRequestRef = useRef(0)

  function clearHistoryTimer(): void {
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current)
      historyTimerRef.current = null
    }
  }

  function perform(value: string): void {
    clearHistoryTimer()
    testRequestRef.current += 1
    setTesting(false)
    const result = convertUrl(value, proxyBase)
    setDetected(result.detected)
    setReversed(result.reversed)
    setConverted(result.converted)
    setTestResult(null)
    if (result.detected && result.converted) {
      onHistoryRef.current({
        url: value.trim(),
        result: result.converted,
        key: result.detected.platform.key,
        time: Date.now(),
      })
    }
  }

  useEffect(() => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
    clearHistoryTimer()
    testRequestRef.current += 1
    setTesting(false)
    setTestResult(null)
    const value = input.trim()
    if (!value) {
      setDetected(null)
      setReversed(null)
      setConverted('')
      setTestResult(null)
      return
    }
    debounceRef.current = window.setTimeout(() => {
      const result = convertUrl(value, proxyBase)
      setDetected(result.detected)
      setReversed(result.reversed)
      setConverted(result.converted)
      if (result.detected && result.converted) {
        // Typing pauses are recorded only after a longer idle window so partial URLs do not
        // flood history; prependXgetHistory deduplicates repeated conversions of the same URL.
        clearHistoryTimer()
        const detectedPlatform = result.detected
        const convertedUrl = result.converted
        historyTimerRef.current = window.setTimeout(() => {
          onHistoryRef.current({
            url: value,
            result: convertedUrl,
            key: detectedPlatform.platform.key,
            time: Date.now(),
          })
        }, 1200)
      }
    }, 250)
    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current)
      debounceRef.current = null
      clearHistoryTimer()
    }
  }, [input, proxyBase])

  useEffect(() => {
    if (convertSignal === 0) return
    perform(inputRef.current)
  }, [convertSignal])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current)
  }, [])

  async function copy(value: string, key: string): Promise<void> {
    const ok = await copyText(value)
    if (!ok) {
      useUiStore.getState().toast(t('development.xget.converter.copy_failed'), 'error')
      return
    }
    useUiStore.getState().toast(t('development.xget.common.copied'), 'success')
    setCopiedKey(key)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(''), 1500)
  }

  function useExample(): void {
    onInputChange(EXAMPLE_URL)
    perform(EXAMPLE_URL)
  }

  async function testLink(): Promise<void> {
    if (!detected || !converted || readOnly || !canProbe) return
    const requestId = ++testRequestRef.current
    setTesting(true)
    setTestResult(null)
    try {
      const path = `/${xgetPathPrefix(detected.platform.key)}${proxyPathFromUpstreamUrl(detected.platform, detected.url.pathname)}${detected.url.search}`
      const result = await xgetApi.probeTarget(path)
      if (requestId !== testRequestRef.current) return
      if (result.ok) {
        const okText = t('development.xget.converter.test_probe_ok', {
          status: result.status,
          ms: result.latency_ms,
          cache: result.cache ?? '-',
        })
        setTestResult({ ok: true, text: okText })
        useUiStore.getState().toast(okText, 'success')
      } else {
        setTestResult({
          ok: false,
          text: t('development.xget.converter.test_probe_fail', {
            msg: `HTTP ${result.status} · ${result.latency_ms} ms`,
          }),
        })
      }
    } catch (error) {
      if (requestId !== testRequestRef.current) return
      const failure = t('development.xget.converter.test_fail', { msg: describeXgetError(error) })
      setTestResult({ ok: false, text: failure })
    } finally {
      if (requestId === testRequestRef.current) setTesting(false)
    }
  }

  function openResult(): void {
    if (converted && !readOnly) window.open(converted, '_blank', 'noopener,noreferrer')
  }

  const batchRows = useMemo(() => convertBatch(batchInput, proxyBase), [batchInput, proxyBase])
  const batchValid = batchRows.filter((row) => row.converted)
  const commands = detected && converted
    ? buildCommands(converted, detected.platform.key, { token: hasProxyToken })
    : []
  const apiTesterHref = converted && detected && !readOnly
    ? `/development/api-tester?xgetUrl=${encodeURIComponent(converted)}&xgetName=${encodeURIComponent(
        `${detected.platform.name} via Xget`,
      )}&xgetToken=${hasProxyToken ? '1' : '0'}`
    : null

  function exportBatchCsv(): void {
    if (!batchRows.length) return
    const blob = new Blob([batchRowsToCsv(batchRows)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'xget-batch.csv'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="shrink-0 border-b border-[var(--border-subtle)] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        {batchMode ? (
          <div className="w-full min-w-0 basis-full">
            <Textarea
              value={batchInput}
              onChange={(event) => setBatchInput(event.target.value)}
              aria-label={t('development.xget.converter.batch_placeholder')}
              placeholder={t('development.xget.converter.batch_placeholder')}
              rows={3}
              className="font-mono text-[length:var(--text-12)]"
            />
          </div>
        ) : (
          <div className="w-full min-w-0 basis-full sm:w-auto sm:basis-auto sm:flex-1">
            <Input
              value={input}
              onChange={(event) => onInputChange(event.target.value)}
              onKeyUp={(event) => {
                if (event.key === 'Enter' && !isImeComposing(event)) perform(input)
              }}
              aria-label={t('development.xget.converter.input_label')}
              placeholder={t('development.xget.converter.placeholder')}
              leading={<Link2 size={15} />}
              className="font-mono text-[length:var(--text-13)]"
            />
          </div>
        )}
        {!batchMode && (
          <Button variant="ghost" size="sm" onClick={useExample} className="shrink-0">
            {t('development.xget.converter.paste_example')}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={batchMode}
          onClick={() => setBatchMode((value) => !value)}
          className="shrink-0"
        >
          {batchMode ? t('development.xget.converter.single_mode') : t('development.xget.converter.batch_mode')}
        </Button>
        {!batchMode && (
          <Button variant="primary" size="sm" icon={<Zap size={15} />} onClick={() => perform(input)} className="ml-auto shrink-0 sm:ml-0">
            {t('development.xget.converter.convert')}
          </Button>
        )}
      </div>

      {batchMode && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <span>{t('development.xget.converter.batch_summary', { total: batchRows.length, ok: batchValid.length })}</span>
            <Button
              variant="secondary"
              size="sm"
              icon={<Copy size={13} />}
              disabled={!batchValid.length}
              onClick={() => void copy(batchValid.map((row) => row.converted).join('\n'), 'batch')}
            >
              {copiedKey === 'batch' ? t('development.xget.common.copied') : t('development.xget.converter.batch_copy_all')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Download size={13} />}
              disabled={!batchRows.length}
              onClick={exportBatchCsv}
            >
              {t('development.xget.converter.batch_export_csv')}
            </Button>
          </div>
          {batchRows.length > 0 && (
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2">
              {batchRows.map((row, index) => (
                <div key={`${index}-${row.input}`} className="flex flex-wrap items-center gap-2 text-[length:var(--text-11)]">
                  <span className="font-mono text-[var(--text-tertiary)]">{index + 1}</span>
                  {row.converted ? (
                    <>
                      <code className="min-w-0 flex-1 truncate font-mono text-[var(--text-primary)]" title={row.converted}>
                        {row.converted}
                      </code>
                      <span className="font-mono text-[var(--text-tertiary)]">{row.platform}</span>
                    </>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-[var(--danger)]" title={row.input}>
                      {row.input} — {t('development.xget.converter.batch_unsupported')}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!batchMode && detected ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--text-13)]">
          <PlatformIcon platformKey={detected.platform.key} category={detected.platform.category} size="sm" />
          <span className="font-medium text-[var(--text-primary)]">{detected.platform.name}</span>
          <PlatformBadge platformKey={detected.platform.key} category={detected.platform.category} size="sm" />
          <span className="font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {detected.platform.hosts[0]}
          </span>
        </div>
      ) : reversed ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--text-13)]">
            <PlatformIcon platformKey={reversed.platform.key} category={reversed.platform.category} size="sm" />
            <span className="font-medium text-[var(--text-primary)]">{reversed.platform.name}</span>
            <PlatformBadge platformKey={reversed.platform.key} category={reversed.platform.category} size="sm" />
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.xget.converter.reverse_title')}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)] text-[var(--text-primary)]" title={reversed.upstreamUrl}>
              {reversed.upstreamUrl}
            </code>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('development.xget.common.copy')}
              onClick={() => void copy(reversed.upstreamUrl, 'reverse')}
              className="shrink-0"
            >
              {copiedKey === 'reverse' ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
            </Button>
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.xget.converter.reverse_hint')}
          </p>
        </div>
      ) : input.trim() && !batchMode ? (
        <p className="mt-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
          {t('development.xget.converter.not_detected')}
        </p>
      ) : null}

      {!batchMode && converted ? (
        <div className="mt-2 space-y-2">
          <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--accent)] bg-[var(--accent-softer)] px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)] text-[var(--accent-on-soft)]" title={converted}>
              {converted}
            </code>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('development.xget.common.copy')}
              onClick={() => void copy(converted, 'result')}
              className="shrink-0"
            >
              {copiedKey === 'result' ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {readOnly && (
              <p className="basis-full text-[length:var(--text-11)] text-[var(--warning)]">
                {t('development.xget.converter.readonly_hint')}
              </p>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={13} />}
              disabled={readOnly}
              onClick={openResult}
              className="text-[length:var(--text-12)]"
            >
              {t('development.xget.converter.open')}
            </Button>
            <a
              href={converted}
              download
              aria-disabled={readOnly}
              tabIndex={readOnly ? -1 : undefined}
              onClick={(event) => {
                if (readOnly) event.preventDefault()
              }}
              className={buttonClass({
                variant: 'secondary',
                size: 'sm',
                className: cn('text-[length:var(--text-12)]', readOnly && 'pointer-events-none opacity-50'),
              })}
            >
              <Download size={13} />
              <span>{t('development.xget.converter.download')}</span>
            </a>
            <Button
              variant="secondary"
              size="sm"
              icon={<RotateCcw size={13} className={cn(testing && 'animate-spin')} />}
              disabled={testing || readOnly || !canProbe}
              title={!canProbe ? t('development.xget.settings.token_owner_only') : undefined}
              onClick={() => void testLink()}
              className="text-[length:var(--text-12)]"
            >
              {testing ? t('development.xget.converter.testing') : t('development.xget.converter.test')}
            </Button>
            {apiTesterHref && (
              <a
                href={apiTesterHref}
                className={buttonClass({
                  variant: 'secondary',
                  size: 'sm',
                  className: 'text-[length:var(--text-12)]',
                })}
              >
                <ExternalLink size={13} />
                <span>{t('development.xget.converter.open_api_tester')}</span>
              </a>
            )}
            {commands.map((command) => (
              <Button
                key={command.name}
                variant="ghost"
                size="sm"
                icon={<SquareTerminal size={13} />}
                title={command.command}
                onClick={() => void copy(command.command, command.name)}
                className="border border-[var(--border-subtle)] bg-[var(--bg-raised)] text-[length:var(--text-12)] text-[var(--text-tertiary)]"
              >
                {copiedKey === command.name ? <Check size={13} className="text-[var(--success)]" /> : command.name}
              </Button>
            ))}
          </div>
          {testResult && (
            <p
              role="status"
              aria-live="polite"
              className={cn(
                'truncate font-mono text-[length:var(--text-11)]',
                testResult.ok ? 'text-[var(--success)]' : 'text-[var(--danger)]',
              )}
            >
              {testResult.text}
            </p>
          )}
        </div>
      ) : null}
    </div>
  )
}
