// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { WEBSSH_BUILTIN_PROVIDERS } from '../src/shared/webssh/providers'
import { WEBSSH_PROVIDER_BRAND_ICONS } from '../src/client/features/webssh/provider-brand-icons'

describe('WebSSH provider brand icons', () => {
  it('gives every cloud provider a distinct local asset', () => {
    const cloudProviders = WEBSSH_BUILTIN_PROVIDERS.filter((provider) => provider.id !== 'idc' && provider.id !== 'other')
    const urls = cloudProviders.map((provider) => WEBSSH_PROVIDER_BRAND_ICONS[provider.id])
    expect(urls.every((url) => typeof url === 'string' && url.length > 0)).toBe(true)
    expect(new Set(urls).size).toBe(urls.length)
  })

  it('keeps generic and custom providers on the monogram fallback', () => {
    expect(WEBSSH_PROVIDER_BRAND_ICONS.idc).toBeUndefined()
    expect(WEBSSH_PROVIDER_BRAND_ICONS.other).toBeUndefined()
    expect(WEBSSH_PROVIDER_BRAND_ICONS['custom:example']).toBeUndefined()
  })
})
