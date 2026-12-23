import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import baseVariant from '@jitl/quickjs-wasmfile-release-sync'
import wasmAsset from '@jitl/quickjs-wasmfile-release-sync/wasm?url'
import type { KeyValue, ScriptContext, TestResult } from '@shared/development/api-tester/types'

/** A line a script wrote to `console`, kept for the response panel's console tab. */
export interface ScriptLog {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug'
  message: string
}

/**
 * How much a script may log before the sandbox stops recording. A script that loops on `console.log`
 * would otherwise grow the collected result without bound and take the 16 MiB heap with it.
 */
export const LOG_LIMIT = 200
export const LOG_MESSAGE_CHARS = 4 * 1024

const PRELUDE = `(function () {
  const LOG_LIMIT = ${LOG_LIMIT};
  const LOG_MESSAGE_CHARS = ${LOG_MESSAGE_CHARS};
  const ctx = JSON.parse(__apiTesterContext);
  const headers = ctx.request.headers.map(function (entry) { return Object.assign({}, entry); });
  const params = ctx.request.params.map(function (entry) { return Object.assign({}, entry); });
  const env = Object.assign({}, ctx.environment);
  const vars = Object.assign({}, ctx.variables);
  const iterationData = Object.assign({}, ctx.iterationData || {});
  const tests = [];
  const envSet = {};
  const envUnset = {};
  const logs = [];
  let logsTruncated = false;
  const describe = function (value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'object') {
      try { return JSON.stringify(value); } catch (error) { return String(value); }
    }
    return String(value);
  };
  const logTo = function (level, args) {
    let message = '';
    for (let index = 0; index < args.length; index += 1) {
      message += (index > 0 ? ' ' : '') + describe(args[index]);
    }
    if (message.length > LOG_MESSAGE_CHARS) {
      message = message.slice(0, LOG_MESSAGE_CHARS) + '…';
      logsTruncated = true;
    }
    if (logs.length >= LOG_LIMIT) { logsTruncated = true; return; }
    logs.push({ level: level, message: message });
  };
  const mk = function (key, value) {
    return { id: Math.random().toString(36).slice(2, 12), key: key, value: value, enabled: true };
  };
  const find = function (list, key) {
    const needle = String(key).toLowerCase();
    for (let index = 0; index < list.length; index += 1) {
      if (String(list[index].key).toLowerCase() === needle) return index;
    }
    return -1;
  };
  const headerApi = {
    add: function (entry) { headers.push(mk(entry.key, entry.value)); },
    upsert: function (entry) {
      const index = find(headers, entry.key);
      if (index >= 0) headers[index] = Object.assign({}, headers[index], { key: entry.key, value: entry.value, enabled: true });
      else headers.push(mk(entry.key, entry.value));
    },
    remove: function (key) { const index = find(headers, key); if (index >= 0) headers.splice(index, 1); },
    get: function (key) { const index = find(headers, key); return index >= 0 ? headers[index].value : ''; }
  };
  const paramApi = {
    add: function (entry) { params.push(mk(entry.key, entry.value)); },
    upsert: function (entry) {
      const index = find(params, entry.key);
      if (index >= 0) params[index] = Object.assign({}, params[index], { key: entry.key, value: entry.value, enabled: true });
      else params.push(mk(entry.key, entry.value));
    },
    remove: function (key) { const index = find(params, key); if (index >= 0) params.splice(index, 1); },
    get: function (key) { const index = find(params, key); return index >= 0 ? params[index].value : ''; }
  };
  let parsed;
  let parsedReady = false;
  const responseHeaders = Object.assign({}, (ctx.response && ctx.response.headers) || {});
  responseHeaders.get = function (name) {
    const needle = String(name).toLowerCase();
    const keys = Object.keys(responseHeaders);
    for (let index = 0; index < keys.length; index += 1) {
      if (keys[index] !== 'get' && keys[index].toLowerCase() === needle) return responseHeaders[keys[index]];
    }
    return '';
  };
  const response = ctx.response ? {
    status: ctx.response.status,
    statusText: ctx.response.statusText,
    code: ctx.response.status,
    headers: responseHeaders,
    body: ctx.response.body,
    durationMs: ctx.response.durationMs,
    sizeBytes: ctx.response.sizeBytes,
    responseTime: ctx.response.durationMs,
    json: function () {
      if (!parsedReady) {
        // Callers check a content type constantly; a raw SyntaxError from JSON.parse reads like a
        // sandbox bug rather than "the response is not JSON".
        try { parsed = JSON.parse(ctx.response.body); }
        catch (error) { throw new Error('Response body is not valid JSON'); }
        parsedReady = true;
      }
      return parsed;
    },
    text: function () { return ctx.response.body; }
  } : undefined;
  if (response) {
    // The response matcher form (pm.response.to.have.status) is the spelling most Postman suites use;
    // it throws inside the pm.test callback, which is what turns the assertion into a failed test.
    response.to = {
      have: {
        status: function (code) {
          if (ctx.response.status !== code) throw new Error('Expected response status ' + code + ', got ' + ctx.response.status);
          return response;
        },
        json: function () {
          try { response.json(); } catch (error) { throw new Error('Expected the response body to be JSON'); }
          return response;
        },
        header: function (name) {
          if (!responseHeaders.get(name)) throw new Error('Expected response header ' + name);
          return response;
        }
      }
    };
  }
  const deepEqual = function (left, right) {
    if (left === right) return true;
    if (left === null || right === null) return false;
    if (typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (let index = 0; index < leftKeys.length; index += 1) {
      if (!deepEqual(left[leftKeys[index]], right[leftKeys[index]])) return false;
    }
    return true;
  };
  // One assertion builder serves both polarities: .to.x and .to.not.x differ only in which side of
  // the boolean fails, so a negation cannot drift away from the assertion it negates.
  const assertionSet = function (actual, negate, api) {
    const check = function (pass, message) {
      if (negate ? pass : !pass) throw new Error((negate ? 'Expected not: ' : 'Expected: ') + message);
      return api;
    };
    const set = {
      equal: function (expected) { return check(actual === expected, JSON.stringify(actual) + ' to equal ' + JSON.stringify(expected)); },
      eql: function (expected) { return check(deepEqual(actual, expected), JSON.stringify(actual) + ' to deeply equal ' + JSON.stringify(expected)); },
      include: function (value) {
        if (typeof actual === 'string') return check(actual.indexOf(String(value)) >= 0, 'text to include ' + value);
        if (Array.isArray(actual)) return check(actual.indexOf(value) >= 0, 'array to include ' + JSON.stringify(value));
        throw new Error('include only supports strings and arrays');
      },
      have: {
        property: function (key, value) {
          if (actual === null || typeof actual !== 'object') throw new Error('Expected an object to inspect');
          const present = key in actual;
          const pass = present && (value === undefined || deepEqual(actual[key], value));
          return check(pass, 'property ' + key);
        }
      },
      be: {
        ok: function () { return check(Boolean(actual), 'a truthy value, got ' + JSON.stringify(actual)); },
        a: function (type) { return set.be.an(type); },
        an: function (type) {
          const actualType = actual === null ? 'null' : Array.isArray(actual) ? 'array' : typeof actual;
          return check(actualType === type, 'type ' + type + ', got ' + actualType);
        },
        above: function (value) { return check(typeof actual === 'number' && actual > value, 'a number above ' + value); },
        below: function (value) { return check(typeof actual === 'number' && actual < value, 'a number below ' + value); }
      }
    };
    set.deep = { equal: set.eql };
    return set;
  };
  const expect = function (actual) {
    const api = {};
    const positive = assertionSet(actual, false, api);
    const negative = assertionSet(actual, true, api);
    positive.not = negative;
    positive.deep = { equal: positive.eql };
    api.to = positive;
    api.not = negative;
    api.be = positive.be;
    api.ok = positive.be.ok;
    return api;
  };
  const pm = {
    environment: {
      set: function (key, value) {
        const name = String(key);
        env[name] = String(value);
        envSet[name] = true;
        delete envUnset[name];
      },
      get: function (key) { return env[String(key)] === undefined ? '' : env[String(key)]; },
      unset: function (key) {
        const name = String(key);
        delete env[name];
        envUnset[name] = true;
        delete envSet[name];
      }
    },
    variables: {
      set: function (key, value) { vars[String(key)] = String(value); },
      get: function (key) { return vars[String(key)] !== undefined ? vars[String(key)] : (env[String(key)] === undefined ? '' : env[String(key)]); },
      unset: function (key) { delete vars[String(key)]; }
    },
    // The data-file row only: a column that shares its name with an environment variable stays
    // readable under each scope without one silently overwriting the other.
    iterationData: {
      get: function (key) { return iterationData[String(key)] === undefined ? '' : iterationData[String(key)]; },
      has: function (key) { return iterationData[String(key)] !== undefined; },
      toObject: function () { return Object.assign({}, iterationData); }
    },
    request: { method: ctx.request.method, url: ctx.request.url, body: ctx.request.body || '', headers: headerApi, params: paramApi },
    response: response,
    dynamic: ctx.dynamic,
    test: function (name, fn) {
      try {
        const returned = fn();
        // QuickJS runs synchronous scripts only: a promise returned here would never settle, so
        // treating it as passed is the one answer that is certainly wrong.
        if (returned && typeof returned.then === 'function') {
          tests.push({ name: String(name), passed: false, skipped: false, error: 'Async test callbacks are not supported in the script sandbox; use synchronous assertions' });
          return;
        }
        tests.push({ name: String(name), passed: true, skipped: false });
      } catch (error) {
        tests.push({ name: String(name), passed: false, skipped: false, error: String(error && error.message ? error.message : error) });
      }
    },
    // QuickJS cannot await a network call the host has to perform, so a script that asks for one is
    // told plainly instead of silently doing nothing.
    sendRequest: function () {
      throw new Error('pm.sendRequest is not supported inside the browser sandbox');
    },
    expect: expect
  };
  pm.test.skip = function (name) {
    tests.push({ name: String(name), passed: true, skipped: true });
  };
  globalThis.pm = pm;
  globalThis.console = {
    log: function () { logTo('log', arguments); },
    info: function () { logTo('info', arguments); },
    warn: function () { logTo('warn', arguments); },
    error: function () { logTo('error', arguments); },
    debug: function () { logTo('debug', arguments); }
  };
  globalThis.__apiTesterCollect = function () {
    return {
      headers: headers,
      params: params,
      variables: vars,
      env: env,
      envSet: Object.keys(envSet),
      envUnset: Object.keys(envUnset),
      tests: tests,
      logs: logs,
      logsTruncated: logsTruncated
    };
  };
})();`

export interface ScriptVmResult {
  headers?: KeyValue[]
  params?: KeyValue[]
  variables: Record<string, string>
  env: Record<string, string>
  tests: TestResult[]
  logs: ScriptLog[]
  logsTruncated: boolean
  /** Keys pm.environment.set named; the environment snapshot alone cannot tell them from untouched keys. */
  envSetKeys: string[]
  /** Keys pm.environment.unset named; a snapshot that merely lacks a key is not a deletion. */
  envUnsetKeys: string[]
  error?: string
}

export interface ScriptVmOptions {
  script: string
  mode: 'pre' | 'tests'
  context: ScriptContext
  deadlineMs?: number
}

function buildVariant() {
  const asset = wasmAsset as unknown
  if (asset instanceof WebAssembly.Module) return newVariant(baseVariant, { wasmModule: asset })
  if (typeof asset === 'string' && asset) return newVariant(baseVariant, { wasmLocation: asset })
  return baseVariant
}

let engine: Promise<QuickJSWASMModule> | null = null

function quickjs(): Promise<QuickJSWASMModule> {
  if (!engine) {
    engine = newQuickJSWASMModuleFromVariant(buildVariant())
    engine.catch(() => {
      engine = null
    })
  }
  return engine
}

export async function executeScript(options: ScriptVmOptions): Promise<ScriptVmResult> {
  const deadline = options.deadlineMs ?? 2_000
  const interpreter = await quickjs()
  const runtime = interpreter.newRuntime()
  const context = runtime.newContext()
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(512 * 1024)
  const deadlineAt = Date.now() + deadline
  runtime.setInterruptHandler(() => Date.now() > deadlineAt)
  let errorMessage = ''
  try {
    const contextHandle = context.newString(JSON.stringify(options.context))
    context.setProp(context.global, '__apiTesterContext', contextHandle)
    contextHandle.dispose()
    const prelude = context.evalCode(PRELUDE, 'prelude.js')
    if (prelude.error) {
      errorMessage = String((context.dump(prelude.error) as { message?: unknown } | undefined)?.message ?? 'sandbox prelude failed')
      prelude.error.dispose()
      return { variables: {}, env: {}, tests: [], logs: [], logsTruncated: false, envSetKeys: [], envUnsetKeys: [], error: errorMessage }
    }
    prelude.value.dispose()
    runtime.setInterruptHandler(() => Date.now() > deadlineAt)
    const program = context.evalCode(`(function (pm) { "use strict";\n${options.script}\n})(pm);`, 'request-script.js')
    if ((program as { error?: unknown }).error) {
      const handle = (program as { error: Parameters<typeof context.dump>[0] }).error
      const dumped = context.dump(handle) as { name?: unknown; message?: unknown } | undefined
      errorMessage = `${dumped?.name ? `${String(dumped.name)}: ` : ''}${String(dumped?.message ?? 'script failed')}`
      handle.dispose()
    } else {
      ;(program as { value: { dispose: () => void } }).value.dispose()
    }
    runtime.setInterruptHandler(() => Date.now() > deadlineAt)
    const collected = context.evalCode('JSON.stringify(__apiTesterCollect())', 'collect.js')
    if (collected.error) {
      const dumped = context.dump(collected.error) as { message?: unknown } | undefined
      collected.error.dispose()
      return {
        variables: {},
        env: {},
        tests: [],
        logs: [],
        logsTruncated: false,
        envSetKeys: [],
        envUnsetKeys: [],
        error: errorMessage || String(dumped?.message ?? 'script result could not be read'),
      }
    }
    const text = context.getString(collected.value)
    collected.value.dispose()
    const parsed = JSON.parse(text) as {
      headers?: KeyValue[]
      params?: KeyValue[]
      variables?: Record<string, string>
      env?: Record<string, string>
      tests?: TestResult[]
      logs?: ScriptLog[]
      logsTruncated?: boolean
      envSet?: string[]
      envUnset?: string[]
    }
    return {
      headers: parsed.headers,
      params: parsed.params,
      variables: parsed.variables ?? {},
      env: parsed.env ?? {},
      tests: parsed.tests ?? [],
      logs: parsed.logs ?? [],
      logsTruncated: parsed.logsTruncated === true,
      envSetKeys: parsed.envSet ?? [],
      envUnsetKeys: parsed.envUnset ?? [],
      error: errorMessage || undefined,
    }
  } catch (error) {
    return {
      variables: {},
      env: {},
      tests: [],
      logs: [],
      logsTruncated: false,
      envSetKeys: [],
      envUnsetKeys: [],
      error: `${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message : String(error)}`,
    }
  } finally {
    context.dispose()
    runtime.dispose()
  }
}
