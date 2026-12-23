// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { runTests } from '../src/client/features/development/api-tester/lib/script-sandbox'
import { executeScript, LOG_LIMIT, LOG_MESSAGE_CHARS } from '../src/client/features/development/api-tester/lib/script-vm'
import type { ScriptContext } from '../src/shared/development/api-tester/types'

function context(): ScriptContext {
  return {
    environment: { base: 'https://api.example.com' },
    variables: { base: 'https://api.example.com' },
    request: {
      method: 'GET',
      url: 'https://api.example.com/users',
      headers: [{ id: '1', key: 'Accept', value: 'application/json', enabled: true }],
      params: [],
      body: '',
    },
    dynamic: { timestamp: 1, uuid: 'u', iso: '1970-01-01T00:00:00.000Z' },
  }
}

describe('API Tester QuickJS sandbox', () => {
  it('runs pre-script mutations', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        pm.variables.set('token', 'abc');
        pm.environment.set('base', 'https://staging.example.com');
        pm.request.headers.upsert({ key: 'X-Token', value: pm.variables.get('token') });
        pm.request.params.add({ key: 'q', value: '1' });
      `,
      context: context(),
    })
    expect(result.error).toBeUndefined()
    expect(result.variables.token).toBe('abc')
    expect(result.env.base).toBe('https://staging.example.com')
    expect(result.headers?.find((header) => header.key === 'X-Token')?.value).toBe('abc')
    expect(result.params?.find((param) => param.key === 'q')?.value).toBe('1')
  })

  it('collects passing and failing pm.test assertions', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true,"items":[1,2]}',
      durationMs: 10,
      sizeBytes: 20,
    }
    const result = await executeScript({
      mode: 'tests',
      script: `
        pm.test('status', () => pm.expect(pm.response.status).to.equal(200));
        pm.test('json', () => pm.expect(pm.response.json().ok).to.be.ok());
        pm.test('fails', () => pm.expect(pm.response.json().items).to.include(9));
      `,
      context: ctx,
    })
    expect(result.tests).toHaveLength(3)
    expect(result.tests.filter((test) => test.passed)).toHaveLength(2)
    expect(result.tests[2]?.error).toContain('include')
  })

  it('supports negation, deep equality, response matchers and header lookup', async () => {
    const ctx = context()
    ctx.response = {
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true,"items":[1,2]}',
      durationMs: 10,
      sizeBytes: 20,
    }
    const result = await executeScript({
      mode: 'tests',
      script: `
        pm.test('not equal', () => pm.expect(pm.response.status).to.not.equal(200));
        pm.test('not ok', () => pm.expect(pm.response.json().missing).to.not.be.ok());
        pm.test('deep', () => pm.expect(pm.response.json().items).to.deep.equal([1, 2]));
        pm.test('status matcher', () => pm.response.to.have.status(201));
        pm.test('json matcher', () => pm.response.to.have.json());
        pm.test('header', () => pm.expect(pm.response.headers.get('Content-Type')).to.include('json'));
        pm.test('type alias', () => pm.expect(pm.response.status).to.be.a('number'));
        pm.test('wrong status', () => pm.response.to.have.status(500));
      `,
      context: ctx,
    })
    expect(result.error).toBeUndefined()
    expect(result.tests.map((test) => test.passed)).toEqual([true, true, true, true, true, true, true, false])
    expect(result.tests[7]?.error).toContain('500')
  })

  it('rejects pm.sendRequest with a clear error instead of doing nothing', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '{}',
      durationMs: 1,
      sizeBytes: 2,
    }
    const result = await executeScript({
      mode: 'tests',
      script: `pm.test('send', () => pm.sendRequest('https://api.example.com/other', function () {}));`,
      context: ctx,
    })
    expect(result.tests).toHaveLength(1)
    expect(result.tests[0]?.passed).toBe(false)
    expect(result.tests[0]?.error).toContain('not supported')
  })

  it('cannot see window or fetch', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `pm.variables.set('windowType', typeof window); pm.variables.set('fetchType', typeof fetch);`,
      context: context(),
    })
    expect(result.variables.windowType).toBe('undefined')
    expect(result.variables.fetchType).toBe('undefined')
  })

  it('stops an infinite loop at the deadline', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: 'while (true) {}',
      context: context(),
      deadlineMs: 100,
    })
    expect(result.error).toBeTruthy()
  })

  it('reports a syntax error without executing', async () => {
    const result = await executeScript({ mode: 'pre', script: 'pm.test(', context: context() })
    expect(result.error).toContain('SyntaxError')
  })

  it('records console output instead of failing the script', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        console.log('plain', 1, true);
        console.info({ a: 1, b: [2, 3] });
        console.warn('careful');
        console.error('broken');
        console.debug('detail');
        pm.variables.set('ran', 'yes');
      `,
      context: context(),
    })
    expect(result.error).toBeUndefined()
    expect(result.variables.ran).toBe('yes')
    expect(result.logs).toEqual([
      { level: 'log', message: 'plain 1 true' },
      { level: 'info', message: '{"a":1,"b":[2,3]}' },
      { level: 'warn', message: 'careful' },
      { level: 'error', message: 'broken' },
      { level: 'debug', message: 'detail' },
    ])
    expect(result.logsTruncated).toBe(false)
  })

  it('describes values console cannot stringify as text', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        console.log(undefined, null);
        const cyclic = {}; cyclic.self = cyclic;
        console.log(cyclic);
      `,
      context: context(),
    })
    expect(result.error).toBeUndefined()
    expect(result.logs[0]?.message).toBe('undefined null')
    expect(result.logs[1]?.message).toBe('[object Object]')
  })

  it('caps how much a script can log', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        for (let index = 0; index < ${LOG_LIMIT + 25}; index += 1) console.log('line ' + index);
      `,
      context: context(),
    })
    expect(result.error).toBeUndefined()
    expect(result.logs).toHaveLength(LOG_LIMIT)
    expect(result.logsTruncated).toBe(true)
  })

  it('caps how long one log line may be', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `console.log('x'.repeat(${LOG_MESSAGE_CHARS + 100}));`,
      context: context(),
    })
    expect(result.logs).toHaveLength(1)
    expect(result.logs[0]?.message.length).toBe(LOG_MESSAGE_CHARS + 1)
    expect(result.logs[0]?.message.endsWith('…')).toBe(true)
    expect(result.logsTruncated).toBe(true)
  })

  it('keeps the logs a script wrote before it threw', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `console.log('before'); throw new Error('boom');`,
      context: context(),
    })
    expect(result.error).toContain('boom')
    expect(result.logs).toEqual([{ level: 'log', message: 'before' }])
  })

  it('still hides window and fetch from a script that can log', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `console.log(typeof window, typeof fetch, typeof document, typeof require);`,
      context: context(),
    })
    expect(result.logs[0]?.message).toBe('undefined undefined undefined undefined')
  })

  it('exposes the current data row through pm.iterationData', async () => {
    const ctx = { ...context(), iterationData: { id: '7', name: 'Ada' } }
    const result = await executeScript({
      mode: 'pre',
      script: `
        pm.variables.set('fromRow', pm.iterationData.get('name'));
        console.log(pm.iterationData.has('id'), pm.iterationData.has('missing'), JSON.stringify(pm.iterationData.toObject()));
      `,
      context: ctx,
    })
    expect(result.error).toBeUndefined()
    expect(result.variables.fromRow).toBe('Ada')
    expect(result.logs[0]?.message).toBe('true false {"id":"7","name":"Ada"}')
  })

  it('fails an async pm.test callback instead of reporting it as passed', async () => {
    const result = await executeScript({
      mode: 'tests',
      script: `
        pm.test('async', async () => { pm.expect(1).to.equal(2); });
        pm.test('sync', () => pm.expect(1).to.equal(1));
        pm.test.skip('skipped', () => pm.expect(1).to.equal(2));
      `,
      context: context(),
    })
    expect(result.error).toBeUndefined()
    expect(result.tests.map((test) => [test.name, test.passed, test.skipped === true])).toEqual([
      ['async', false, false],
      ['sync', true, false],
      ['skipped', true, true],
    ])
    expect(result.tests[0]?.error).toContain('Async test callbacks are not supported')
  })

  it('answers a non-JSON response body with a readable error', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/html' },
      body: '<html>not json</html>',
      durationMs: 1,
      sizeBytes: 21,
    }
    const result = await executeScript({
      mode: 'tests',
      script: `
        pm.test('json parse', () => { pm.response.json(); });
      `,
      context: ctx,
    })
    expect(result.tests[0]?.passed).toBe(false)
    expect(result.tests[0]?.error).toBe('Response body is not valid JSON')
  })

  it('supports the expanded chai-style assertions and response status classes', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true,"items":[1,2]}',
      durationMs: 1,
      sizeBytes: 26,
    }
    const result = await executeScript({
      mode: 'tests',
      script: `
        pm.test('true', () => pm.expect(pm.response.status).to.be.a('number').and.equal(200));
        pm.test('true flag', () => pm.expect(true).to.be.true);
        pm.test('false flag', () => pm.expect(false).to.be.false);
        pm.test('null flag', () => pm.expect(null).to.be.null);
        pm.test('undefined flag', () => pm.expect(undefined).to.be.undefined);
        pm.test('exist', () => pm.expect(1).to.exist);
        pm.test('empty', () => pm.expect([]).to.be.empty);
        pm.test('lengthOf', () => pm.expect(pm.response.json().items).to.have.lengthOf(2));
        pm.test('match', () => pm.expect('hello world').to.match(/world/));
        pm.test('property', () => pm.expect(pm.response.json()).to.have.property('ok', true));
        pm.test('keys', () => pm.expect(pm.response.json()).to.have.keys(['ok', 'items']));
        pm.test('oneOf', () => pm.expect('b').to.be.oneOf(['a', 'b']));
        pm.test('satisfy', () => pm.expect(4).to.satisfy((value) => value % 2 === 0));
        pm.test('within', () => pm.expect(5).to.be.within(1, 10));
        pm.test('closeTo', () => pm.expect(1.01).to.be.closeTo(1, 0.05));
        pm.test('instanceOf', () => pm.expect([]).to.be.instanceOf(Array));
        pm.test('not true', () => pm.expect(false).to.not.be.true);
        pm.test('ok class', () => pm.response.to.be.ok());
        pm.test('success class', () => pm.response.to.be.success());
        pm.test('redirect class', () => { let threw = false; try { pm.response.to.be.redirect(); } catch (error) { threw = true; } pm.expect(threw).to.be.true; });
        pm.test('client error class', () => { let threw = false; try { pm.response.to.be.clientError(); } catch (error) { threw = true; } pm.expect(threw).to.be.true; });
        pm.test('server error class', () => { let threw = false; try { pm.response.to.be.serverError(); } catch (error) { threw = true; } pm.expect(threw).to.be.true; });
        pm.test('body', () => pm.response.to.have.body('{"ok":true,"items":[1,2]}'));
        pm.test('json body', () => pm.response.to.have.jsonBody({ ok: true, items: [1, 2] }));
      `,
      context: ctx,
    })
    expect(result.error).toBeUndefined()
    expect(result.tests.filter((test) => !test.passed)).toEqual([])
    expect(result.tests).toHaveLength(24)
  })

  it('exposes pm.info, writable pm.globals and pm.request.body.update', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        pm.globals.set('tenant', 'acme');
        pm.globals.unset('stale');
        pm.request.body.update({ mode: 'urlencoded', urlencoded: [{ key: 'a b', value: '1' }] });
        pm.request.body.update('{"replaced":true}');
        pm.variables.set('iter', String(pm.info.iteration) + '/' + String(pm.info.iterationCount) + ':' + pm.info.eventName + ':' + pm.info.requestName);
      `,
      context: {
        ...context(),
        globals: { stale: 'old', keep: 'yes' },
        info: { eventName: 'prerequest', iteration: 1, iterationCount: 3, requestName: 'list users', requestId: 'req-1' },
      },
    })
    expect(result.error).toBeUndefined()
    expect(result.globals).toEqual({ keep: 'yes', tenant: 'acme' })
    expect(result.globalSetKeys).toEqual(['tenant'])
    expect(result.globalUnsetKeys).toEqual(['stale'])
    expect(result.body).toBe('{"replaced":true}')
    expect(result.variables.iter).toBe('1/3:prerequest:list users')
  })

  it('reads and writes collection variables and reports local variable writes', async () => {
    const result = await executeScript({
      mode: 'pre',
      script: `
        pm.collectionVariables.set('tenant', 'acme');
        pm.collectionVariables.unset('stale');
        pm.variables.set('local', 'yes');
        pm.variables.unset('gone');
        console.log(pm.collectionVariables.get('tenant') + ':' + pm.variables.get('collOnly') + ':' + pm.variables.get('gOnly'));
      `,
      context: {
        ...context(),
        variables: { base: 'https://api.example.com', gone: '1' },
        collectionVariables: { stale: 'old', collOnly: 'c' },
        globals: { gOnly: 'g' },
      },
    })
    expect(result.error).toBeUndefined()
    expect(result.collectionVariables).toEqual({ collOnly: 'c', tenant: 'acme' })
    expect(result.collectionSetKeys).toEqual(['tenant'])
    expect(result.collectionUnsetKeys).toEqual(['stale'])
    expect(result.variables.local).toBe('yes')
    expect(result.variables.gone).toBeUndefined()
    expect(result.variableSetKeys).toEqual(['local'])
    expect(result.variableUnsetKeys).toEqual(['gone'])
    expect(result.logs.map((entry) => entry.message)).toEqual(['acme:c:g'])
  })

  it('returns local variable writes made by test scripts', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '',
      durationMs: 1,
      sizeBytes: 0,
    }
    const result = await runTests(`pm.variables.set('fromTests', 'yes');`, ctx)
    expect(result.error).toBeUndefined()
    expect(result.variables.fromTests).toBe('yes')
    expect(result.variableSetKeys).toEqual(['fromTests'])
  })
})
