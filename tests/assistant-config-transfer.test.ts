import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from '../src/shared/assistant'
import { exportAssistantConfig, importAssistantConfig } from '../src/worker/assistant/config-transfer'
import type { AssistantStore } from '../src/worker/assistant/store'

function store(over: Record<string, unknown> = {}) {
  return {
    getSettings: vi.fn(async () => ({ ...DEFAULT_ASSISTANT_SETTINGS, activeModelId: 'm-local', limits: { ...DEFAULT_ASSISTANT_SETTINGS.limits, maxRequestsPerDay: 7 } })),
    listProviders: vi.fn(async () => [{
      id: 'p1', label: 'Vendor', icon: 'sparkles', protocol: 'openai', baseUrl: 'https://api.test',
      endpoints: {}, keyLastUsedAt: null, reasoningDialect: null, sticky: false, hasKey: true, keyHint: '1234', createdAt: 1, updatedAt: 1,
    }]),
    listModels: vi.fn(async () => [{
      id: 'm1', providerId: 'p1', model: 'gpt', label: 'GPT', icon: '', temperature: 0.4,
      maxOutputTokens: null, reasoning: 'auto', contextTokens: null, vision: true, enabled: true,
      purpose: 'chat', kind: 'text', supportsTools: true, noTools: false, maxInputTokens: null,
      modalities: [], topP: null, customParams: [], protocol: null,
    }]),
    listSkills: vi.fn(async () => []),
    listProjects: vi.fn(async () => []),
    listKnowledgeBases: vi.fn(async () => []),
    listMcpServers: vi.fn(async () => []),
    createKnowledgeBase: vi.fn(async (input: { name: string }) => ({ id: 'kb-new', ...input })),
    createMcpServer: vi.fn(async (input: { label: string }) => ({ id: 'mcp-new', ...input })),
    saveSettings: vi.fn(async (settings: unknown) => settings),
    createProvider: vi.fn(async (input: { label: string }) => ({ id: 'p-new', label: input.label })),
    createModel: vi.fn(async (input: { model: string }) => ({ id: 'm-new', ...input })),
    updateModel: vi.fn(async () => null),
    insertSkill: vi.fn(async (input: { title: string }) => ({ id: 's-new', ...input })),
    createProject: vi.fn(async (input: { name: string }) => ({ id: 'pr-new', ...input })),
    ...over,
  } as unknown as AssistantStore
}

describe('assistant config transfer', () => {
  it('never exports a key or a local-only setting', async () => {
    const bundle = await exportAssistantConfig(store())
    const text = JSON.stringify(bundle)
    expect(text).not.toContain('1234')
    expect(text).not.toContain('keyHint')
    expect(text).not.toContain('m-local')
    expect(bundle.settings).not.toHaveProperty('activeModelId')
    expect(bundle.settings).not.toHaveProperty('limits')
    expect(bundle.providers[0]).not.toHaveProperty('hasKey')
  })

  it('merges by identity and leaves the local settings alone', async () => {
    const s = store()
    const summary = await importAssistantConfig(s, {
      format: 'inkstone-assistant-config',
      version: 1,
      settings: { ...DEFAULT_ASSISTANT_SETTINGS, activeModelId: 'from-file', agentName: 'Mine' },
      providers: [{ id: 'p1', label: 'Vendor', baseUrl: 'https://api.test', protocol: 'openai' }],
      models: [{ id: 'm1', providerId: 'p1', model: 'gpt', label: 'GPT', purpose: 'chat' }],
      skills: [],
      projects: [],
    })
    expect(summary.settings).toBe(true)
    expect(vi.mocked(s.saveSettings).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      agentName: 'Mine',
      activeModelId: 'm-local',
    }))
    expect(summary.providers).toBe(0)
    expect(summary.models).toBe(0)
    expect(summary.skipped).toBe(2)
  })

  it('creates missing providers and models without a key', async () => {
    const s = store({
      createProvider: vi.fn(async (input: { label: string }) => ({ id: 'p-new', label: input.label })),
      createModel: vi.fn(async (input: { model: string }) => ({ id: 'm-new', ...input })),
    })
    const summary = await importAssistantConfig(s, {
      format: 'inkstone-assistant-config',
      version: 1,
      providers: [{ id: 'p-old', label: 'New Vendor', baseUrl: 'https://new.test', protocol: 'openai' }],
      models: [{ id: 'm-old', providerId: 'p-old', model: 'new-model', label: 'New', purpose: 'chat' }],
      skills: [],
      projects: [],
    })
    expect(summary.providers).toBe(1)
    expect(summary.models).toBe(1)
    expect(vi.mocked(s.createProvider).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ apiKey: '' }))
    expect(vi.mocked(s.createModel).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ providerId: 'p-new', model: 'new-model' }))
  })

  it('skips a provider whose address points inside the network', async () => {
    const s = store()
    const summary = await importAssistantConfig(s, {
      format: 'inkstone-assistant-config', version: 1,
      providers: [
        { id: 'p-bad', label: 'Inside', baseUrl: 'http://127.0.0.1:8080/v1', protocol: 'openai' },
        { id: 'p-bad2', label: 'Endpoint', baseUrl: 'https://new.test/v1', protocol: 'openai', endpoints: { anthropic: 'http://169.254.169.254/' } },
      ],
      models: [], skills: [], projects: [],
    })
    expect(summary.providers).toBe(0)
    expect(summary.skipped).toBe(2)
    expect(s.createProvider).not.toHaveBeenCalled()
  })

  it('keeps an uploaded icon intact and leaves a bare skill glyph alone', async () => {
    const s = store()
    const png = `data:image/png;base64,${'A'.repeat(200)}`
    await importAssistantConfig(s, {
      format: 'inkstone-assistant-config', version: 1,
      providers: [{ id: 'p-new', label: 'New Vendor', baseUrl: 'https://new.test/v1', protocol: 'openai', icon: png }],
      models: [], skills: [{ id: 's1', title: 'A skill', content: 'Body', icon: '🦊' }],
      projects: [{ id: 'pr1', name: 'Notes', icon: png }],
    })
    expect(vi.mocked(s.createProvider).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ icon: png }))
    expect(vi.mocked(s.createProject).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ icon: png }))
    // The skill list prints its icon as the character itself, so the importer must not normalise it.
    expect(vi.mocked(s.insertSkill).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ icon: '🦊' }))
  })

  it('does not export or overwrite the logging and plaintext posture', async () => {
    const s = store({
      getSettings: vi.fn(async () => ({
        ...DEFAULT_ASSISTANT_SETTINGS,
        revealKeysAlways: true, logRequestBodies: true, logMaxRows: 4321,
      })),
    })
    const bundle = await exportAssistantConfig(s)
    expect(bundle.settings).not.toHaveProperty('revealKeysAlways')
    expect(bundle.settings).not.toHaveProperty('logRequestBodies')
    expect(bundle.settings).not.toHaveProperty('logMaxRows')

    // A shared file that still names those switches must not lower the importing account's posture.
    await importAssistantConfig(s, {
      format: 'inkstone-assistant-config', version: 1,
      settings: { ...bundle.settings, revealKeysAlways: false, logRequestBodies: false, logMaxRows: 1 },
      providers: [], models: [], skills: [], projects: [],
    })
    const saved = vi.mocked(s.saveSettings).mock.calls[0]?.[0]
    expect(saved?.revealKeysAlways).toBe(true)
    expect(saved?.logRequestBodies).toBe(true)
    expect(saved?.logMaxRows).toBe(4321)
  })

  it('carries the sticky pin through an export and import instead of silently clearing it', async () => {
    const s = store({
      listProviders: vi.fn(async () => [{
        id: 'p1', label: 'Vendor', icon: 'sparkles', protocol: 'openai', baseUrl: 'https://api.test',
        endpoints: {}, keyLastUsedAt: null, reasoningDialect: null, sticky: true, hasKey: true,
        keyHint: '1234', createdAt: 1, updatedAt: 1,
      }]),
    })
    const bundle = await exportAssistantConfig(s)
    expect(bundle.providers[0]?.sticky).toBe(true)

    const target = store({ listProviders: vi.fn(async () => []) })
    await importAssistantConfig(target, {
      ...bundle,
      providers: bundle.providers.map((entry) => ({ ...entry, label: 'Restored Vendor' })),
    })
    expect(vi.mocked(target.createProvider).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ sticky: true }))
  })

  it('restores knowledge bases and disabled MCP definitions without credentials', async () => {
    const source = store({
      listModels: vi.fn(async () => [{
        id: 'm1', providerId: 'p1', model: 'gpt', label: 'GPT', icon: '', temperature: 0.4,
        maxOutputTokens: null, reasoning: 'auto', contextTokens: null, vision: true, enabled: true,
        purpose: 'chat', kind: 'text', supportsTools: true, noTools: false, maxInputTokens: null,
        modalities: [], topP: null, customParams: [{ key: 'api_key', value: 'never-export-this' }], protocol: null,
      }]),
      listKnowledgeBases: vi.fn(async () => [{
        id: 'kb-old', name: 'Research', description: 'Sources', includeScope: ['folder-1'], excludeScope: [], createdAt: 1, updatedAt: 1,
      }]),
      listMcpServers: vi.fn(async () => [{
        id: 'mcp-old', label: 'Docs', url: 'https://mcp.example.org', description: 'Documentation',
        transport: 'streamableHttp', timeoutSeconds: 20, enabled: true, toolMode: 'auto', toolModes: {},
        hasKey: true, authorization: { authorized: true }, createdAt: 1, updatedAt: 1,
      }]),
      listProjects: vi.fn(async () => [{
        id: 'pr-old', name: 'Agent', knowledgeBaseIds: ['kb-old'], mcpServerIds: ['mcp-old'],
      }]),
    })
    const bundle = await exportAssistantConfig(source)
    expect(bundle.version).toBe(2)
    expect(bundle.knowledgeBases[0]?.name).toBe('Research')
    expect(bundle.mcpServers[0]).toEqual({
      id: 'mcp-old', label: 'Docs', url: 'https://mcp.example.org', description: 'Documentation',
      transport: 'streamableHttp', timeoutSeconds: 20,
    })
    expect(JSON.stringify(bundle)).not.toContain('never-export-this')
    expect(JSON.stringify(bundle)).not.toContain('authorization')
    expect(JSON.stringify(bundle)).not.toContain('hasKey')

    const target = store({
      listProviders: vi.fn(async () => []),
      listModels: vi.fn(async () => []),
      createProvider: vi.fn(async (input: { label: string }) => ({ id: 'p-new', label: input.label })),
      createModel: vi.fn(async (input: { model: string }) => ({ id: 'm-new', ...input })),
    })
    const summary = await importAssistantConfig(target, {
      ...bundle,
      projects: [{ id: 'pr-old', name: 'Agent', knowledgeBaseIds: ['kb-old'], mcpServerIds: ['mcp-old'] }],
    })
    expect(summary.knowledgeBases).toBe(1)
    expect(summary.mcpServers).toBe(1)
    expect(vi.mocked(target.createMcpServer).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      label: 'Docs', enabled: false, toolMode: 'ask',
    }))
    expect(vi.mocked(target.createProject).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      knowledgeBaseIds: ['kb-new'], mcpServerIds: ['mcp-new'],
    }))
  })

  it('keeps tool policy and privacy settings from an imported config', async () => {
    const s = store()
    await importAssistantConfig(s, {
      format: 'inkstone-assistant-config', version: 2,
      settings: {
        ...DEFAULT_ASSISTANT_SETTINGS,
        toolModes: { write: 'auto' }, toolGrants: { destructive: 'always' },
        fetchExternalImages: true, llmDebug: true, noteScope: ['foreign-folder'],
      },
      providers: [], models: [], knowledgeBases: [], mcpServers: [], skills: [], projects: [],
    })
    const saved = vi.mocked(s.saveSettings).mock.calls[0]?.[0] as AssistantSettings
    expect(saved.toolModes).toEqual(DEFAULT_ASSISTANT_SETTINGS.toolModes)
    expect(saved.toolGrants).toEqual(DEFAULT_ASSISTANT_SETTINGS.toolGrants)
    expect(saved.fetchExternalImages).toBe(DEFAULT_ASSISTANT_SETTINGS.fetchExternalImages)
    expect(saved.llmDebug).toBe(DEFAULT_ASSISTANT_SETTINGS.llmDebug)
    expect(saved.noteScope).toEqual(DEFAULT_ASSISTANT_SETTINGS.noteScope)
  })
})
