import { useEffect, useMemo, useState } from 'react'
import { Select, Input } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import type { HttpRequestConfig, RequestKind } from '@shared/development/api-tester/types'
import {
  CODEGEN_LANGUAGES,
  generateCode,
} from '../lib/codegen'
import {
  prepareCodegenRequest,
  toCodegenRequest,
  type CodegenAuthNotice,
} from '../lib/codegen-request'
import { activeVariables, type Variable } from '../lib/variables'
import { useApiTesterStore } from '../store'
import { CodeBlock } from './CodeBlock'

const LANG_GROUPS = (() => {
  const groups = new Map<string, typeof CODEGEN_LANGUAGES>()
  for (const language of CODEGEN_LANGUAGES) {
    const list = groups.get(language.category) ?? []
    list.push(language)
    groups.set(language.category, list)
  }
  return Array.from(groups.entries())
})()

export function CodegenPanel({
  request,
  kind,
}: {
  request: HttpRequestConfig | null
  kind: RequestKind
}) {
  const [langId, setLangId] = useState('curl')
  const [query, setQuery] = useState('')
  const selected = CODEGEN_LANGUAGES.find((language) => language.id === langId)
  const activeState = useApiTesterStore((s) => s.state)
  const variables = useMemo(() => activeVariables(activeState), [activeState])
  const oauthMissing = request?.auth.type === 'oauth2' && !request.auth.oauth2?.accessToken
  const dynamicAuth = request?.auth.type === 'jwt' || request?.auth.type === 'aws-sigv4' || request?.auth.type === 'digest'
  const quickLanguages = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle) {
      return CODEGEN_LANGUAGES.filter((language) =>
        language.label.toLowerCase().includes(needle) || language.id.toLowerCase().includes(needle))
    }
    const defaults = CODEGEN_LANGUAGES.slice(0, 10)
    if (selected && !defaults.some((language) => language.id === selected.id)) {
      return [...defaults, selected]
    }
    return defaults
  }, [query, selected])

  const syncCode = useMemo(() => {
    if (!request || dynamicAuth) return ''
    try {
      return generateCode(langId, toCodegenRequest(request, kind, variables))
    } catch (error) {
      console.warn('[inkstone] API Tester code generation failed', error)
      return t('development.apitester.codegen_failed')
    }
  }, [dynamicAuth, kind, langId, request, variables])

  const [dynamicCode, setDynamicCode] = useState<{
    request: HttpRequestConfig
    kind: RequestKind
    variables: readonly Variable[]
    langId: string
    code: string
    notice?: CodegenAuthNotice
  } | null>(null)

  useEffect(() => {
    if (!request || !dynamicAuth) return
    let cancelled = false
    const fail = (error: unknown) => {
      console.warn('[inkstone] API Tester code generation failed', error)
      if (cancelled) return
      setDynamicCode({
        request, kind, variables, langId,
        code: t('development.apitester.codegen_failed'),
      })
    }
    void prepareCodegenRequest(request, kind, variables)
      .then((prepared) => {
        if (cancelled) return
        setDynamicCode({
          request, kind, variables, langId,
          code: generateCode(langId, prepared.request),
          notice: prepared.notice,
        })
      })
      .catch(fail)
    return () => {
      cancelled = true
    }
  }, [dynamicAuth, kind, langId, request, variables])

  const currentDynamic = dynamicCode &&
    dynamicCode.request === request &&
    dynamicCode.kind === kind &&
    dynamicCode.variables === variables &&
    dynamicCode.langId === langId
    ? dynamicCode
    : null
  const code = dynamicAuth ? currentDynamic?.code ?? '' : syncCode
  const authNotice = dynamicAuth ? currentDynamic?.notice : undefined

  return (
    <div className="h-full overflow-y-auto overscroll-contain p-2" data-slot="api-tester-codegen">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={langId}
            onChange={(event) => setLangId(event.target.value)}
            aria-label={t('development.apitester.codegen_select_lang')}
            className="w-60"
          >
            {LANG_GROUPS.map(([category, languages]) => (
              <optgroup key={category} label={category}>
                {languages.map((language) => (
                  <option key={language.id} value={language.id}>
                    {language.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('development.apitester.codegen_filter_languages')}
            aria-label={t('development.apitester.codegen_filter_languages')}
            density="sm"
            className="w-44 text-[length:var(--text-11)]"
          />
        </div>
        {oauthMissing && (
          <p role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] px-2 py-1 text-[length:var(--text-10-5)] text-[var(--warning)]">
            {t('development.apitester.codegen_oauth_missing')}
          </p>
        )}
        {authNotice === 'digest_challenge' && (
          <p role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] px-2 py-1 text-[length:var(--text-10-5)] text-[var(--warning)]">
            {t('development.apitester.codegen_digest_notice')}
          </p>
        )}
        {authNotice === 'auth_config' && (
          <p role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] px-2 py-1 text-[length:var(--text-10-5)] text-[var(--warning)]">
            {t('development.apitester.codegen_auth_missing')}
          </p>
        )}
        <CodeBlock code={code} lang={langId} label={selected?.label} />
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('development.apitester.codegen_select_lang')}>
          {quickLanguages.map((language) => (
            <Button
              key={language.id}
              size="sm"
              variant={language.id === langId ? 'secondary' : 'ghost'}
              aria-pressed={language.id === langId}
              className="px-2 text-[length:var(--text-10-5)]"
              onClick={() => setLangId(language.id)}
            >
              {language.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
