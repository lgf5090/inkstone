import { useId, useMemo, useRef, useState } from 'react'
import { File as FileIcon, Upload, X } from 'lucide-react'
import { MAX_FILE_BYTES } from '@shared/development/api-tester/limits'
import type { BodyType, HttpRequestConfig } from '@shared/development/api-tester/types'
import { Select } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { t, type MessageKey } from '../../../../lib/i18n'
import { formatBytes } from '../../../../lib/time'
import { errorMessage, uploadFile } from '../api'
import { deleteUploadedFile } from '../lib/uploads'
import { KvEditor } from './KvEditor'
import { VariableAutocomplete, type AutocompleteVariable } from './VariableAutocomplete'

const BODY_TYPES: ReadonlyArray<{ value: BodyType; labelKey: MessageKey }> = [
  { value: 'none', labelKey: 'development.apitester.body_none' },
  { value: 'json', labelKey: 'development.apitester.body_json' },
  { value: 'form-urlencoded', labelKey: 'development.apitester.body_form_urlencoded' },
  { value: 'form-data', labelKey: 'development.apitester.body_form_data' },
  { value: 'raw', labelKey: 'development.apitester.body_raw' },
  { value: 'binary', labelKey: 'development.apitester.body_binary' },
]

/**
 * The request body tab: type switch, text/form editors and the binary upload.
 *
 * The upload is async, so the node it belongs to is read from a ref at completion time: the user may
 * have switched to another request while the file was in flight, and the result must not land there.
 */
export function RequestBodyEditor({
  nodeId,
  request,
  variables,
  onRequestChange,
  onRequestCommit,
}: {
  nodeId: string
  request: HttpRequestConfig
  variables: readonly AutocompleteVariable[]
  /** Applies a single field change to the request the caller is currently rendering. */
  onRequestChange: (patch: Partial<HttpRequestConfig>) => void
  /** Replaces the whole request, used after an upload so no edit lands on a stale copy. */
  onRequestCommit: (request: HttpRequestConfig) => void
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const requestRef = useRef(request)
  const nodeIdRef = useRef(nodeId)
  const commitRef = useRef(onRequestCommit)
  requestRef.current = request
  nodeIdRef.current = nodeId
  commitRef.current = onRequestCommit

  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const jsonStatusId = useId()

  const hasFile = Boolean(request.bodyFileId || request.bodyFileName)
  const bodyIgnored = request.method === 'GET' || request.method === 'HEAD'
  const jsonCheck = useMemo(() => {
    if (request.bodyType !== 'json' || !request.body.trim()) return null
    try {
      const parsed: unknown = JSON.parse(request.body)
      return { error: null as string | null, formatted: JSON.stringify(parsed, null, 2) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error), formatted: null }
    }
  }, [request.body, request.bodyType])

  const formatJson = () => {
    if (jsonCheck?.formatted) onRequestChange({ body: jsonCheck.formatted })
  }

  const removeFile = () => {
    const previousId = request.bodyFileId
    setUploadError(null)
    onRequestChange({ bodyFileId: undefined, bodyFileName: undefined, bodyFileSize: undefined })
    if (previousId) deleteUploadedFile(previousId, nodeId)
  }

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const target = event.target
    const file = target.files?.[0]
    target.value = ''
    if (!file) return
    if (file.size > MAX_FILE_BYTES) {
      setUploadError(t('api.error.payload_too_large'))
      return
    }
    const node = nodeIdRef.current
    const previousId = requestRef.current.bodyFileId
    setUploadError(null)
    setUploading(true)
    try {
      const uploaded = await uploadFile(file, file.type.startsWith('image/') ? 'image' : 'bin', file.name)
      if (nodeIdRef.current !== node) {
        deleteUploadedFile(uploaded.id, node)
        return
      }
      commitRef.current({
        ...requestRef.current,
        body: '',
        bodyFileId: uploaded.id,
        bodyFileName: uploaded.name,
        bodyFileSize: uploaded.size,
      })
      if (previousId && previousId !== uploaded.id) {
        deleteUploadedFile(previousId, node)
      }
    } catch (error) {
      setUploadError(errorMessage(error))
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-2">
      {bodyIgnored && request.bodyType !== 'none' && (
        <p role="alert" className="text-[length:var(--text-11)] text-[var(--warning)]">
          {t('development.apitester.body_ignored_get')}
        </p>
      )}
      <Select
        aria-label={t('development.apitester.body')}
        value={request.bodyType}
        density="sm"
        className="w-52 text-[length:var(--text-12)]"
        onChange={(event) => onRequestChange({ bodyType: event.target.value as BodyType })}
      >
        {BODY_TYPES.map((body) => (
          <option key={body.value} value={body.value}>
            {t(body.labelKey)}
          </option>
        ))}
      </Select>

      {request.bodyType === 'none' && (
        <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {t('development.apitester.no_body_hint')}
        </p>
      )}

      {(request.bodyType === 'json' || request.bodyType === 'raw') && (
        <div className="space-y-1.5">
          {request.bodyType === 'json' && (
            <div className="flex flex-wrap items-center gap-2">
              {jsonCheck && (
                <span
                  id={jsonStatusId}
                  role={jsonCheck.error ? 'alert' : undefined}
                  className={jsonCheck.error
                    ? 'min-w-0 flex-1 text-[length:var(--text-11)] text-[var(--danger)]'
                    : 'min-w-0 flex-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]'}
                >
                  {jsonCheck.error
                    ? t('development.apitester.json_invalid', { msg: jsonCheck.error })
                    : t('development.apitester.json_valid')}
                </span>
              )}
              {request.bodyType === 'json' && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  disabled={!jsonCheck?.formatted}
                  onClick={formatJson}
                >
                  {t('development.apitester.json_format')}
                </Button>
              )}
            </div>
          )}
          <VariableAutocomplete
            multiline
            value={request.body}
            variables={variables}
            placeholder={t(
              request.bodyType === 'json'
                ? 'development.apitester.json_body_placeholder'
                : 'development.apitester.raw_body_placeholder',
            )}
            ariaLabel={t(
              request.bodyType === 'json'
                ? 'development.apitester.body_json'
                : 'development.apitester.body_raw',
            )}
            highlightLanguage={request.bodyType === 'json' ? 'json' : undefined}
            invalid={Boolean(jsonCheck?.error)}
            describedBy={jsonCheck ? jsonStatusId : undefined}
            className="min-h-[220px] resize-y font-mono text-[length:var(--text-12)]"
            onValueChange={(body) => onRequestChange({ body })}
          />
        </div>
      )}

      {(request.bodyType === 'form-urlencoded' || request.bodyType === 'form-data') && (
        <KvEditor
          items={request.formFields}
          variables={variables}
          keyPlaceholder={t('development.apitester.field_name')}
          valuePlaceholder={t('development.apitester.field_value')}
          allowFile={request.bodyType === 'form-data'}
          onFileRemoved={(fileId) => deleteUploadedFile(fileId, nodeId)}
          onChange={(formFields) => onRequestChange({ formFields })}
        />
      )}

      {request.bodyType === 'binary' && (
        <div className="space-y-2">
          <input
            ref={fileInputRef}
            type="file"
            className="sr-only"
            tabIndex={-1}
            aria-label={t('development.apitester.choose_file')}
            onChange={(event) => void handleFileChange(event)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<Upload size={13} />}
              loading={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('development.apitester.choose_file')}
            </Button>
            {hasFile && (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] px-2 py-1.5 text-[length:var(--text-12)]">
                <FileIcon size={13} aria-hidden="true" className="shrink-0 text-[var(--text-tertiary)]" />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {request.bodyFileName ?? t('development.apitester.file_selected')}
                </span>
                {typeof request.bodyFileSize === 'number' && (
                  <span className="shrink-0 text-[var(--text-tertiary)]">{formatBytes(request.bodyFileSize)}</span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 text-[var(--danger)]"
                  icon={<X size={12} />}
                  onClick={removeFile}
                >
                  {t('development.apitester.remove_file')}
                </Button>
              </div>
            )}
          </div>
          {!hasFile && (
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.binary_hint')}
            </p>
          )}
          {uploadError && (
            <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">
              {uploadError}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
