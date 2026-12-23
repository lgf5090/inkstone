import { useId, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { AuthConfig, AuthType, KeyValue, OAuth2Config } from '@shared/development/api-tester/types'
import { Select } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { VariableAutocomplete, type AutocompleteVariable } from './VariableAutocomplete'
import { OAuth2Editor } from './OAuth2Editor'
import { defaultAwsSigV4Config, defaultDigestConfig, defaultJwtConfig } from '../lib/auth-signing'

function emptyOAuth2(): OAuth2Config {
  return {
    authUrl: '',
    tokenUrl: '',
    clientId: '',
    clientSecret: '',
    scope: '',
    accessToken: '',
  }
}

export function AuthEditor({
  auth,
  onChange,
  variables = [],
  headers = [],
  inheritedAuthFrom,
  context = 'request',
}: {
  auth: AuthConfig
  onChange: (auth: AuthConfig) => void
  variables?: readonly AutocompleteVariable[]
  /** Request headers, used to warn when the Auth panel overrides a manually written one. */
  headers?: readonly KeyValue[]
  /** The parent folder whose auth applies while this request stays on `inherit`. */
  inheritedAuthFrom?: string
  /** Requests can inherit or explicitly disable auth; folders only choose no auth or a scheme. */
  context?: 'request' | 'folder'
}) {
  const id = useId()
  const [showSensitive, setShowSensitive] = useState(false)

  const options: Array<{ value: AuthType; label: string }> = [
    ...(context === 'folder'
      ? [{ value: 'none' as const, label: t('development.apitester.no_auth') }]
      : [
          { value: 'inherit' as const, label: t('development.apitester.auth_inherit') },
          { value: 'none' as const, label: t('development.apitester.auth_none_override') },
        ]),
    { value: 'bearer', label: t('development.apitester.bearer_token') },
    { value: 'basic', label: t('development.apitester.basic_auth') },
    { value: 'apikey-header', label: t('development.apitester.api_key_header') },
    { value: 'apikey-query', label: t('development.apitester.api_key_query') },
    { value: 'oauth2', label: t('development.apitester.oauth2') },
    { value: 'jwt', label: t('development.apitester.jwt_bearer') },
    { value: 'aws-sigv4', label: t('development.apitester.aws_sigv4') },
    { value: 'digest', label: t('development.apitester.digest_auth') },
  ]

  const showToggle =
    auth.type === 'bearer' ||
    auth.type === 'basic' ||
    auth.type === 'apikey-header' ||
    auth.type === 'apikey-query' ||
    auth.type === 'jwt' ||
    auth.type === 'aws-sigv4' ||
    auth.type === 'digest'
  const secretType = showSensitive ? 'text' : 'password'
  const enabledHeaders = headers.filter((header) => header.enabled !== false && header.key.trim())
  const manualAuthorization = enabledHeaders.some((header) => header.key.trim().toLowerCase() === 'authorization')
  const manualCookie = enabledHeaders.some((header) => header.key.trim().toLowerCase() === 'cookie')
  const authWritesAuthorization =
    auth.type === 'bearer' ||
    auth.type === 'basic' ||
    auth.type === 'oauth2' ||
    auth.type === 'jwt' ||
    auth.type === 'aws-sigv4' ||
    auth.type === 'digest'

  return (
    <div className="space-y-2">
      <Select
        aria-label={t('development.apitester.auth')}
        value={auth.type}
        density="sm"
        className="text-[length:var(--text-12)]"
        onChange={(event) => onChange({ ...auth, type: event.target.value as AuthType })}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>

      {context === 'request' && manualAuthorization && authWritesAuthorization && (
        <p className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] p-2 text-[length:var(--text-10-5)] text-[var(--warning)]">
          {t('development.apitester.auth_manual_authorization_hint')}
        </p>
      )}
      {context === 'request' && manualCookie && (
        <p className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] p-2 text-[length:var(--text-10-5)] text-[var(--warning)]">
          {t('development.apitester.auth_manual_cookie_hint')}
        </p>
      )}

      {auth.type === 'inherit' && inheritedAuthFrom && (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('development.apitester.auth_inherited_from', { name: inheritedAuthFrom })}
        </p>
      )}

      {auth.type === 'bearer' && (
        <div className="space-y-1">
          <label htmlFor={`${id}-token`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('development.apitester.token')}
          </label>
          <VariableAutocomplete
            id={`${id}-token`}
            value={auth.token}
            variables={variables}
            type={secretType}
            density="sm"
            className="text-[length:var(--text-12)]"
            onValueChange={(token) => onChange({ ...auth, token })}
          />
        </div>
      )}

      {auth.type === 'basic' && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-username`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.username')}
            </label>
            <VariableAutocomplete
              id={`${id}-username`}
              value={auth.username}
              variables={variables}
              density="sm"
              className="text-[length:var(--text-12)]"
              onValueChange={(username) => onChange({ ...auth, username })}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-password`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.password')}
            </label>
            <VariableAutocomplete
              id={`${id}-password`}
              value={auth.password}
              variables={variables}
              type={secretType}
              density="sm"
              className="text-[length:var(--text-12)]"
              onValueChange={(password) => onChange({ ...auth, password })}
            />
          </div>
        </div>
      )}

      {(auth.type === 'apikey-header' || auth.type === 'apikey-query') && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-key-name`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.key_name_label')}
            </label>
            <VariableAutocomplete
              id={`${id}-key-name`}
              value={auth.keyName}
              variables={variables}
              density="sm"
              className="text-[length:var(--text-12)]"
              onValueChange={(keyName) => onChange({ ...auth, keyName })}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-key-value`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.key_value_label')}
            </label>
            <VariableAutocomplete
              id={`${id}-key-value`}
              value={auth.keyValue}
              variables={variables}
              type={secretType}
              density="sm"
              className="text-[length:var(--text-12)]"
              onValueChange={(keyValue) => onChange({ ...auth, keyValue })}
            />
          </div>
        </div>
      )}

      {showToggle && (
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={showSensitive}
          icon={showSensitive ? <EyeOff size={13} /> : <Eye size={13} />}
          onClick={() => setShowSensitive((current) => !current)}
        >
          {showSensitive ? t('development.apitester.hide_sensitive') : t('development.apitester.show_sensitive')}
        </Button>
      )}

      {auth.type === 'oauth2' && (
        <OAuth2Editor config={auth.oauth2 ?? emptyOAuth2()} onChange={(oauth2) => onChange({ ...auth, oauth2 })} />
      )}

      {auth.type === 'jwt' && (() => {
        const jwt = { ...defaultJwtConfig(), ...auth.jwt }
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`${id}-jwt-alg`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.jwt_algorithm')}
                </label>
                <Select
                  id={`${id}-jwt-alg`}
                  value={jwt.algorithm}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onChange={(event) => onChange({ ...auth, jwt: { ...jwt, algorithm: event.target.value as typeof jwt.algorithm } })}
                >
                  <option value="HS256">{t('development.apitester.jwt_hs256')}</option>
                  <option value="HS384">{t('development.apitester.jwt_hs384')}</option>
                  <option value="HS512">{t('development.apitester.jwt_hs512')}</option>
                </Select>
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-jwt-exp`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.jwt_expires_in')}
                </label>
                <input
                  id={`${id}-jwt-exp`}
                  type="number"
                  min={0}
                  max={86_400 * 365}
                  value={jwt.expiresInSec}
                  className="field-input text-[length:var(--text-12)]"
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    if (Number.isFinite(next)) onChange({ ...auth, jwt: { ...jwt, expiresInSec: Math.max(0, Math.trunc(next)) } })
                  }}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id}-jwt-secret`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.jwt_secret')}
              </label>
              <VariableAutocomplete
                id={`${id}-jwt-secret`}
                value={jwt.secret}
                variables={variables}
                type={secretType}
                density="sm"
                className="text-[length:var(--text-12)]"
                onValueChange={(secret) => onChange({ ...auth, jwt: { ...jwt, secret } })}
              />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(['issuer', 'audience', 'subject'] as const).map((field) => (
                <div key={field} className="space-y-1">
                  <label htmlFor={`${id}-jwt-${field}`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t(`development.apitester.jwt_${field}`)}
                  </label>
                  <VariableAutocomplete
                    id={`${id}-jwt-${field}`}
                    value={jwt[field]}
                    variables={variables}
                    density="sm"
                    className="text-[length:var(--text-12)]"
                    onValueChange={(value) => onChange({ ...auth, jwt: { ...jwt, [field]: value } })}
                  />
                </div>
              ))}
            </div>
          </div>
        )
      })()}

      {auth.type === 'aws-sigv4' && (() => {
        const aws = { ...defaultAwsSigV4Config(), ...auth.awsSigV4 }
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`${id}-aws-key`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.aws_access_key')}
                </label>
                <VariableAutocomplete
                  id={`${id}-aws-key`}
                  value={aws.accessKeyId}
                  variables={variables}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(accessKeyId) => onChange({ ...auth, awsSigV4: { ...aws, accessKeyId } })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-aws-secret`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.aws_secret_key')}
                </label>
                <VariableAutocomplete
                  id={`${id}-aws-secret`}
                  value={aws.secretAccessKey}
                  variables={variables}
                  type={secretType}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(secretAccessKey) => onChange({ ...auth, awsSigV4: { ...aws, secretAccessKey } })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-aws-region`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.aws_region')}
                </label>
                <VariableAutocomplete
                  id={`${id}-aws-region`}
                  value={aws.region}
                  variables={variables}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(region) => onChange({ ...auth, awsSigV4: { ...aws, region } })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-aws-service`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.aws_service')}
                </label>
                <VariableAutocomplete
                  id={`${id}-aws-service`}
                  value={aws.service}
                  variables={variables}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(service) => onChange({ ...auth, awsSigV4: { ...aws, service } })}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id}-aws-token`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.apitester.aws_session_token')}
              </label>
              <VariableAutocomplete
                id={`${id}-aws-token`}
                value={aws.sessionToken}
                variables={variables}
                type={secretType}
                density="sm"
                className="text-[length:var(--text-12)]"
                onValueChange={(sessionToken) => onChange({ ...auth, awsSigV4: { ...aws, sessionToken } })}
              />
            </div>
          </div>
        )
      })()}

      {auth.type === 'digest' && (() => {
        const digest = { ...defaultDigestConfig(), ...auth.digest }
        return (
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor={`${id}-digest-user`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.username')}
                </label>
                <VariableAutocomplete
                  id={`${id}-digest-user`}
                  value={digest.username}
                  variables={variables}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(username) => onChange({ ...auth, digest: { ...digest, username } })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-digest-pass`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.password')}
                </label>
                <VariableAutocomplete
                  id={`${id}-digest-pass`}
                  value={digest.password}
                  variables={variables}
                  type={secretType}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onValueChange={(password) => onChange({ ...auth, digest: { ...digest, password } })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-digest-alg`} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.apitester.digest_algorithm')}
                </label>
                <Select
                  id={`${id}-digest-alg`}
                  value={digest.algorithm}
                  density="sm"
                  className="text-[length:var(--text-12)]"
                  onChange={(event) => onChange({ ...auth, digest: { ...digest, algorithm: event.target.value as typeof digest.algorithm } })}
                >
                  <option value="MD5">{t('development.apitester.digest_md5')}</option>
                  <option value="SHA-256">{t('development.apitester.digest_sha256')}</option>
                </Select>
              </div>
            </div>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.digest_hint')}
            </p>
          </div>
        )
      })()}
    </div>
  )
}
