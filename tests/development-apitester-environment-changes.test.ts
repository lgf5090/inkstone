// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import { executeScript } from '../src/client/features/development/api-tester/lib/script-vm'
import type { ScriptContext } from '../src/shared/development/api-tester/types'

const apiMock = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  getState: vi.fn(),
  putState: vi.fn(),
  listHistory: vi.fn(),
  appendHistory: vi.fn(),
  clearHistory: vi.fn(),
  createWsTicket: vi.fn(),
  deleteWorkspace: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))

const uiMock = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('../src/client/features/development/api-tester/api', () => apiMock)
vi.mock('../src/client/store/ui', () => ({ useUi: { getState: () => uiMock } }))

const { useApiTesterStore } = await import('../src/client/features/development/api-tester/store')
const { applyEnvironmentChanges } = await import('../src/client/features/development/api-tester/send')

const ENVIRONMENT_ID = '01m99dahkt0sam38qx3kvew1e1'

function variable(key: string, value: string, enabled = true) {
  return { id: `id-${key}`, key, value, enabled }
}

function seedEnvironment(variables: ReturnType<typeof variable>[], active = true): void {
  useApiTesterStore.setState({
    activeWorkspaceId: '01m99dahkt0sam38qx3kvew1w1',
    state: {
      ...defaultState('01m99dahkt0sam38qx3kvew1w1'),
      environments: [{ id: ENVIRONMENT_ID, name: 'Staging', variables }],
      activeEnvId: active ? ENVIRONMENT_ID : null,
    },
  })
}

function environmentVariables() {
  const environment = useApiTesterStore.getState().state.environments.find((entry) => entry.id === ENVIRONMENT_ID)
  return (environment?.variables ?? []).map((entry) => ({ key: entry.key, value: entry.value, enabled: entry.enabled }))
}

function scriptContext(environment: Record<string, string>): ScriptContext {
  return {
    environment,
    variables: { ...environment },
    request: { method: 'GET', url: 'https://api.example.com', headers: [], params: [], body: '' },
    dynamic: { timestamp: 1, uuid: 'u', iso: '1970-01-01T00:00:00.000Z' },
  }
}

beforeEach(() => {
  uiMock.toast.mockReset()
})

describe('applyEnvironmentChanges', () => {
  it('keeps a disabled variable the script never mentioned', () => {
    seedEnvironment([variable('token', 'live', true), variable('debugToken', 'off', false)])

    applyEnvironmentChanges(useApiTesterStore, { env: { token: 'live' }, envSetKeys: [], envUnsetKeys: [] })

    expect(environmentVariables()).toEqual([
      { key: 'token', value: 'live', enabled: true },
      { key: 'debugToken', value: 'off', enabled: false },
    ])
  })

  it('deletes only the key the script unset', () => {
    seedEnvironment([variable('token', 'live'), variable('stale', 'old'), variable('keep', 'yes')])

    applyEnvironmentChanges(useApiTesterStore, {
      env: { token: 'live', keep: 'yes' },
      envSetKeys: [],
      envUnsetKeys: ['stale'],
    })

    expect(environmentVariables().map((entry) => entry.key)).toEqual(['token', 'keep'])
  })

  it('updates and adds only the keys the script set', () => {
    seedEnvironment([variable('token', 'live')])

    applyEnvironmentChanges(useApiTesterStore, {
      env: { token: 'rotated', fresh: 'new' },
      envSetKeys: ['token', 'fresh'],
      envUnsetKeys: [],
    })

    expect(environmentVariables()).toEqual([
      { key: 'token', value: 'rotated', enabled: true },
      { key: 'fresh', value: 'new', enabled: true },
    ])
  })

  it('turns a disabled variable back on when the script sets it', () => {
    seedEnvironment([variable('token', 'off', false)])

    applyEnvironmentChanges(useApiTesterStore, { env: { token: 'on' }, envSetKeys: ['token'], envUnsetKeys: [] })

    expect(environmentVariables()).toEqual([{ key: 'token', value: 'on', enabled: false }])
  })

  it('writes nothing when the script made no environment call', () => {
    seedEnvironment([variable('token', 'live'), variable('off', 'x', false)])
    const before = useApiTesterStore.getState().state.environments

    applyEnvironmentChanges(useApiTesterStore, { env: {}, envSetKeys: [], envUnsetKeys: [] })

    expect(useApiTesterStore.getState().state.environments).toBe(before)
  })

  it('says so instead of dropping the writes when no environment is selected', () => {
    seedEnvironment([variable('token', 'live')], false)

    applyEnvironmentChanges(useApiTesterStore, { env: { token: 'rotated' }, envSetKeys: ['token'], envUnsetKeys: [] })

    expect(uiMock.toast).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when there is no environment and the script wrote nothing to it', () => {
    seedEnvironment([variable('token', 'live')], false)

    applyEnvironmentChanges(useApiTesterStore, { env: {}, envSetKeys: [], envUnsetKeys: [] })

    expect(uiMock.toast).not.toHaveBeenCalled()
  })
})

describe('sandbox environment intent', () => {
  it('reports the keys set and unset separately from the snapshot', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        pm.environment.set('token', 'rotated');
        pm.environment.unset('stale');
      `,
      context: scriptContext({ token: 'live', stale: 'old', untouched: 'same' }),
    })

    expect(result.error).toBeUndefined()
    expect(result.envSetKeys).toEqual(['token'])
    expect(result.envUnsetKeys).toEqual(['stale'])
    // The snapshot still carries every enabled key, which is exactly why absence cannot mean deletion.
    expect(result.env.untouched).toBe('same')
  })

  it('lets a later set win over an earlier unset of the same key', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `pm.environment.unset('token'); pm.environment.set('token', 'again');`,
      context: scriptContext({ token: 'live' }),
    })

    expect(result.envSetKeys).toEqual(['token'])
    expect(result.envUnsetKeys).toEqual([])
    expect(result.env.token).toBe('again')
  })

  it('lets a later unset win over an earlier set of the same key', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `pm.environment.set('token', 'again'); pm.environment.unset('token');`,
      context: scriptContext({ token: 'live' }),
    })

    expect(result.envSetKeys).toEqual([])
    expect(result.envUnsetKeys).toEqual(['token'])
  })

  it('reports no intent for a script that only reads the environment', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `pm.variables.set('copy', pm.environment.get('token'));`,
      context: scriptContext({ token: 'live' }),
    })

    expect(result.envSetKeys).toEqual([])
    expect(result.envUnsetKeys).toEqual([])
    expect(result.variables.copy).toBe('live')
  })
})

describe('the send path end to end', () => {
  it('keeps a disabled variable after a send that runs a pre-request script', async () => {
    seedEnvironment([variable('token', 'live', true), variable('debugToken', 'off', false)])

    const pre = await executeScript({
      mode: 'pre',
      script: `pm.environment.set('token', 'rotated');`,
      context: scriptContext({ token: 'live' }),
    })
    applyEnvironmentChanges(useApiTesterStore, pre)

    expect(environmentVariables()).toEqual([
      { key: 'token', value: 'rotated', enabled: true },
      { key: 'debugToken', value: 'off', enabled: false },
    ])
    expect(defaultRequest().method).toBe('GET')
  })
})
