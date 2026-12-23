import { useEffect, useDeferredValue, useId, useMemo, useState } from 'react'
import { Variable as VariableIcon } from 'lucide-react'
import { defaultRequest } from '@shared/development/api-tester/state'
import type {
  CollectionNode,
  HttpRequestConfig,
  KeyValue,
  TagNode,
} from '@shared/development/api-tester/types'
import { Input } from '../../../../components/form'
import { Badge } from '../../../../components/primitives'
import { Tabs } from '../../../../components/tabs'
import { t } from '../../../../lib/i18n'
import { parseCurl } from '../lib/curl-parser'
import { paramsFromUrl, urlFromParams } from '../lib/url-params'
import { collectVarNames, type Variable } from '../lib/variables'
import { AuthEditor } from './AuthEditor'
import { DescriptionPanel } from './DescriptionPanel'
import { GraphqlSchemaPanel } from './GraphqlSchemaPanel'
import { KvEditor } from './KvEditor'
import { RequestBodyEditor } from './RequestBodyEditor'
import { RequestMetaBar } from './RequestMetaBar'
import { RequestUrlBar } from './RequestUrlBar'
import { ScriptField } from './ScriptField'
import { VariableAutocomplete } from './VariableAutocomplete'

type RequestTab = 'params' | 'headers' | 'auth' | 'body' | 'preScript' | 'tests' | 'desc' | 'query' | 'variables'

const REST_TABS: readonly RequestTab[] = ['params', 'headers', 'auth', 'body', 'preScript', 'tests', 'desc']
const GRAPHQL_TABS: readonly RequestTab[] = ['query', 'variables', 'headers', 'auth', 'preScript', 'tests', 'desc']

export interface RequestBuilderProps {
  node: CollectionNode
  tags: TagNode[]
  variables: Variable[]
  loading: boolean
  /** Name of the parent folder whose auth applies while this request's own auth is `none`. */
  inheritedAuthFrom?: string
  onCancel?: () => void
  onChange: (patch: Partial<CollectionNode>) => void
  onSend: () => void
}

export function RequestBuilder({
  node,
  tags,
  variables,
  loading,
  inheritedAuthFrom,
  onCancel,
  onChange,
  onSend,
}: RequestBuilderProps) {
  const request = node.request ?? defaultRequest()
  const kind = node.kind ?? 'rest'
  const isGraphql = kind === 'graphql'
  const fallbackTab: RequestTab = isGraphql ? 'query' : 'params'
  const tabs = isGraphql ? GRAPHQL_TABS : REST_TABS

  const panelId = useId()
  const [tab, setTab] = useState<RequestTab>(fallbackTab)
  const [curlWarnings, setCurlWarnings] = useState<string[]>([])

  useEffect(() => {
    setCurlWarnings([])
  }, [node.id])

  const activeTab = tabs.includes(tab) ? tab : fallbackTab

  const update = (patch: Partial<HttpRequestConfig>) => onChange({ request: { ...request, ...patch } })

  // The table is a view of the URL, so it is derived rather than stored: a workspace saved before the
  // two were tied together still shows the query it carries.
  const params = useMemo(() => paramsFromUrl(request.url, request.params), [request.url, request.params])

  const deferredBody = useDeferredValue(request.body)
  const deferredGraphqlQuery = useDeferredValue(request.graphqlQuery)
  const deferredGraphqlVariables = useDeferredValue(request.graphqlVariables)

  const missingVars = useMemo(() => {
    const defined = new Set(variables.map((variable) => variable.key))
    const names = new Set<string>()
    const texts = [
      request.url,
      deferredBody,
      deferredGraphqlQuery,
      deferredGraphqlVariables,
      ...request.headers.map((header) => header.key + header.value),
      ...params.map((param) => param.key + param.value),
      ...request.formFields.map((field) => field.key + field.value),
    ]
    for (const text of texts) {
      for (const name of collectVarNames(text)) {
        if (!defined.has(name)) names.add(name)
      }
    }
    return [...names]
  }, [request.url, request.headers, params, request.formFields, deferredBody, deferredGraphqlQuery, deferredGraphqlVariables, variables])

  const changeUrl = (url: string) => {
    if (curlWarnings.length > 0) setCurlWarnings([])
    update({ url })
  }

  const changeParams = (next: KeyValue[]) => {
    update({ params: next, url: urlFromParams(request.url, next) })
  }

  const handlePaste = (event: React.ClipboardEvent) => {
    if (request.url) return
    const pasted = event.clipboardData?.getData('text') ?? ''
    const trimmed = pasted.trim()
    if (!/^curl(\.exe)?\s/i.test(trimmed)) return
    event.preventDefault()
    try {
      const parsed = parseCurl(trimmed)
      update({
        url: parsed.request.url,
        method: parsed.request.method,
        headers: parsed.request.headers,
        params: parsed.request.params,
        bodyType: parsed.request.bodyType,
        body: parsed.request.body,
        formFields: parsed.request.formFields,
        auth: parsed.request.auth,
      })
      setCurlWarnings(parsed.warnings.map((warning) => warning.flag ?? warning.code))
    } catch (error) {
      console.warn('[inkstone] API Tester cURL paste fell back to the URL', error)
      update({ url: pasted })
    }
  }

  const tabItems = tabs.map((id) => {
    if (id === 'params') {
      const count = params.filter((param) => param.key).length
      return { id, label: count > 0 ? `${t('development.apitester.params')} (${count})` : t('development.apitester.params') }
    }
    if (id === 'headers') {
      const count = request.headers.filter((header) => header.key).length
      return { id, label: count > 0 ? `${t('development.apitester.headers')} (${count})` : t('development.apitester.headers') }
    }
    if (id === 'auth') return { id, label: t('development.apitester.auth') }
    if (id === 'body') return { id, label: t('development.apitester.body') }
    if (id === 'preScript') return { id, label: t('development.apitester.pre_script') }
    if (id === 'tests') return { id, label: t('development.apitester.tests') }
    if (id === 'query') return { id, label: t('development.apitester.query') }
    if (id === 'variables') return { id, label: t('development.apitester.variables') }
    return { id, label: t('development.apitester.desc') }
  })

  const graphqlVariablesInvalid = useMemo(() => {
    if (!isGraphql || !request.graphqlVariables.trim()) return false
    try {
      JSON.parse(request.graphqlVariables)
      return false
    } catch {
      return true
    }
  }, [isGraphql, request.graphqlVariables])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RequestMetaBar
        name={node.name}
        tags={tags}
        selectedTagIds={node.tags}
        onNameChange={(name) => onChange({ name })}
        onTagsChange={(tagIds) => onChange({ tags: tagIds })}
      />

      <RequestUrlBar
        request={request}
        variables={variables}
        isGraphql={isGraphql}
        loading={loading}
        onCancel={onCancel}
        onSend={onSend}
        onRequestChange={update}
        onUrlChange={changeUrl}
        onPaste={handlePaste}
      />

      {(variables.length > 0 || missingVars.length > 0 || curlWarnings.length > 0) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] px-3 py-1">
          <VariableIcon size={12} aria-hidden="true" className="text-[var(--text-quaternary)]" />
          {variables.length > 0 && (
            <Badge tone="neutral">{t('development.apitester.env_vars', { count: variables.length })}</Badge>
          )}
          {missingVars.map((name) => (
            <Badge key={name} tone="warning">
              {t('development.apitester.undefined_var', { name })}
            </Badge>
          ))}
          {curlWarnings.map((warning, index) => (
            <Badge key={`${warning}-${index}`} tone="warning">
              {warning}
            </Badge>
          ))}
        </div>
      )}

      <div className="shrink-0 border-b border-[var(--border-subtle)] px-2 py-1">
        <Tabs value={activeTab} onChange={setTab} items={tabItems} label={t('development.apitester.request')} panelId={panelId} />
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${panelId}-tab-${activeTab}`}
        className="min-h-0 flex-1 overflow-y-auto p-2"
      >
        {activeTab === 'params' && (
          <KvEditor items={params} variables={variables} onChange={changeParams} />
        )}

        {activeTab === 'headers' && (
          <KvEditor items={request.headers} variables={variables} onChange={(headers) => update({ headers })} />
        )}

        {activeTab === 'auth' && (
          <AuthEditor
            auth={request.auth}
            variables={variables}
            headers={request.headers}
            inheritedAuthFrom={inheritedAuthFrom}
            onChange={(auth) => update({ auth })}
          />
        )}

        {activeTab === 'query' && (
          <div className="space-y-1">
            <VariableAutocomplete
              multiline
              value={request.graphqlQuery}
              variables={variables}
              placeholder={t('development.apitester.query_placeholder')}
              ariaLabel={t('development.apitester.query')}
              className="min-h-[260px] resize-y font-mono text-[length:var(--text-12)]"
              onValueChange={(graphqlQuery) => update({ graphqlQuery })}
            />
            <Input
              value={request.graphqlOperationName ?? ''}
              aria-label={t('development.apitester.graphql_operation_name')}
              placeholder={t('development.apitester.graphql_operation_name')}
              density="sm"
              className="font-mono text-[length:var(--text-12)]"
              onChange={(event) => update({ graphqlOperationName: event.target.value })}
            />
            <GraphqlSchemaPanel
              request={request}
              variables={variables}
              onInsert={(field) => {
                const args = field.args.length > 0 ? `(${field.args.map((arg) => `${arg.name}: $${arg.name}`).join(', ')})` : ''
                const insertion = `  ${field.name}${args}`
                const query = request.graphqlQuery.trim()
                update({ graphqlQuery: query ? `${query}\n${insertion}` : `{\n${insertion}\n}` })
              }}
            />
          </div>
        )}

        {activeTab === 'variables' && (
          <div className="space-y-1">
            <VariableAutocomplete
              multiline
              value={request.graphqlVariables}
              variables={variables}
              placeholder={t('development.apitester.variables_placeholder')}
              ariaLabel={t('development.apitester.variables')}
              className="min-h-[260px] resize-y font-mono text-[length:var(--text-12)]"
              onValueChange={(graphqlVariables) => update({ graphqlVariables })}
            />
            {graphqlVariablesInvalid && (
              <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">
                {t('development.apitester.invalid_graphql_variables')}
              </p>
            )}
          </div>
        )}

        {activeTab === 'body' && (
          <RequestBodyEditor
            key={node.id}
            nodeId={node.id}
            request={request}
            variables={variables}
            onRequestChange={update}
            onRequestCommit={(next) => onChange({ request: next })}
          />
        )}

        {activeTab === 'preScript' && (
          <ScriptField
            value={node.preScript ?? ''}
            kind="pre"
            placeholder={t('development.apitester.pre_script_placeholder')}
            label={t('development.apitester.pre_script')}
            hint={t('development.apitester.pre_script_hint')}
            onChange={(value) => onChange({ preScript: value })}
          />
        )}

        {activeTab === 'tests' && (
          <ScriptField
            value={node.tests ?? ''}
            kind="tests"
            placeholder={t('development.apitester.tests_placeholder')}
            label={t('development.apitester.tests')}
            hint={t('development.apitester.tests_hint')}
            onChange={(value) => onChange({ tests: value })}
          />
        )}

        {activeTab === 'desc' && (
          <DescriptionPanel
            value={node.description ?? ''}
            onChange={(value) => onChange({ description: value })}
          />
        )}
      </div>
    </div>
  )
}
