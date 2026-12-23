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
  const globals = Object.assign({}, ctx.globals || {});
  const collectionVariables = Object.assign({}, ctx.collectionVariables || {});
  const vars = Object.assign({}, ctx.variables);
  const iterationData = Object.assign({}, ctx.iterationData || {});
  const tests = [];
  const envSet = {};
  const envUnset = {};
  const globalSet = {};
  const globalUnset = {};
  const collectionSet = {};
  const collectionUnset = {};
  const varsSet = {};
  const varsUnset = {};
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
  const lookupRecord = function (record, key) {
    const name = String(key);
    if (Object.prototype.hasOwnProperty.call(record, name)) return record[name];
    const needle = name.toLowerCase();
    const keys = Object.keys(record);
    for (let index = 0; index < keys.length; index += 1) {
      if (keys[index].toLowerCase() === needle) return record[keys[index]];
    }
    return undefined;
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
    const statusClass = function (low, high, label) {
      if (ctx.response.status < low || ctx.response.status > high) throw new Error('Expected response status to be ' + label + ', got ' + ctx.response.status);
      return response;
    };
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
        },
        body: function (value) {
          if (ctx.response.body !== value) throw new Error('Expected response body to equal ' + JSON.stringify(value));
          return response;
        },
        jsonBody: function (value) {
          let body;
          try { body = response.json(); } catch (error) { throw new Error('Expected the response body to be JSON'); }
          if (!deepEqual(body, value)) throw new Error('Expected response JSON body to deeply equal ' + JSON.stringify(value));
          return response;
        }
      },
      be: {
        ok: function () { return statusClass(200, 299, '2xx'); },
        success: function () { return statusClass(200, 299, '2xx'); },
        redirect: function () { return statusClass(300, 399, '3xx'); },
        clientError: function () { return statusClass(400, 499, '4xx'); },
        serverError: function () { return statusClass(500, 599, '5xx'); }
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
    const describeValue = function (value) {
      if (typeof value === 'string') return value;
      try { return JSON.stringify(value); } catch (error) { return String(value); }
    };
    const typeOf = function (value) {
      return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    };
    const propertyOf = function (key, value) {
      if (actual === null || typeof actual !== 'object') throw new Error('Expected an object to inspect');
      const present = key in actual;
      const pass = present && (value === undefined || deepEqual(actual[key], value));
      return check(pass, 'property ' + key);
    };
    const keysOf = function (expected) {
      const pass = actual !== null && typeof actual === 'object' && expected.every(function (key) { return key in actual; });
      return check(pass, 'keys ' + expected.join(', '));
    };
    const lengthOf = function (length) {
      const pass = actual !== null && actual !== undefined && actual.length === length;
      return check(pass, 'length ' + length);
    };
    const within = function (min, max) {
      return check(typeof actual === 'number' && actual >= min && actual <= max, 'a number within ' + min + '..' + max);
    };
    const closeTo = function (expected, delta) {
      return check(typeof actual === 'number' && Math.abs(actual - expected) <= delta, 'a number within ' + delta + ' of ' + expected);
    };
    const instanceOf = function (ctor) {
      const name = ctor && ctor.name ? ctor.name : 'constructor';
      return check(actual instanceof ctor, 'an instance of ' + name);
    };
    const have = {
      property: propertyOf,
      keys: function () {
        const args = Array.prototype.slice.call(arguments);
        return keysOf(args.length === 1 && Array.isArray(args[0]) ? args[0] : args);
      },
      lengthOf: lengthOf,
      length: lengthOf
    };
    const set = {
      equal: function (expected) { return check(actual === expected, describeValue(actual) + ' to equal ' + describeValue(expected)); },
      eql: function (expected) { return check(deepEqual(actual, expected), describeValue(actual) + ' to deeply equal ' + describeValue(expected)); },
      include: function (value) {
        if (typeof actual === 'string') return check(actual.indexOf(String(value)) >= 0, 'text to include ' + value);
        if (Array.isArray(actual)) return check(actual.indexOf(value) >= 0, 'array to include ' + describeValue(value));
        throw new Error('include only supports strings and arrays');
      },
      match: function (pattern) {
        const pass = actual !== null && actual !== undefined && new RegExp(pattern).test(String(actual));
        return check(pass, 'text to match ' + pattern);
      },
      property: propertyOf,
      keys: have.keys,
      lengthOf: lengthOf,
      length: lengthOf,
      oneOf: function (list) {
        const pass = Array.isArray(list) && list.some(function (entry) { return deepEqual(entry, actual) || entry === actual; });
        return check(pass, 'one of ' + describeValue(list));
      },
      satisfy: function (fn) {
        return check(typeof fn === 'function' && Boolean(fn(actual)), 'value to satisfy the predicate');
      },
      within: within,
      closeTo: closeTo,
      instanceOf: instanceOf,
      have: have,
      be: {
        ok: function () { return check(Boolean(actual), 'a truthy value, got ' + describeValue(actual)); },
        a: function (type) { return set.be.an(type); },
        an: function (type) {
          const actualType = typeOf(actual);
          return check(actualType === type, 'type ' + type + ', got ' + actualType);
        },
        above: function (value) { return check(typeof actual === 'number' && actual > value, 'a number above ' + value); },
        below: function (value) { return check(typeof actual === 'number' && actual < value, 'a number below ' + value); },
        within: within,
        closeTo: closeTo,
        instanceOf: instanceOf,
        oneOf: function (list) {
          const pass = Array.isArray(list) && list.some(function (entry) { return deepEqual(entry, actual) || entry === actual; });
          return check(pass, 'one of ' + describeValue(list));
        }
      }
    };
    const be = set.be;
    const defineBe = function (name, pass, message) {
      Object.defineProperty(be, name, { get: function () { return check(pass(), message); }, enumerable: false });
    };
    defineBe('true', function () { return actual === true; }, describeValue(actual) + ' to be true');
    defineBe('false', function () { return actual === false; }, describeValue(actual) + ' to be false');
    defineBe('null', function () { return actual === null; }, describeValue(actual) + ' to be null');
    defineBe('undefined', function () { return actual === undefined; }, describeValue(actual) + ' to be undefined');
    defineBe('exist', function () { return actual !== null && actual !== undefined; }, describeValue(actual) + ' to exist');
    defineBe('empty', function () {
      if (typeof actual === 'string' || Array.isArray(actual)) return actual.length === 0;
      return actual !== null && typeof actual === 'object' && Object.keys(actual).length === 0;
    }, describeValue(actual) + ' to be empty');
    // Alias chains Chai scripts lean on between assertions (to.be.a(...).and.include(...)).
    set.and = set;
    set.that = set;
    set.which = set;
    set.to = set;
    set.with = set;
    set.at = set;
    set.of = set;
    set.same = set;
    set.but = set;
    set.does = set;
    set.still = set;
    set.also = set;
    set.has = have;
    set.deep = { equal: set.eql, include: set.include, have: have };
    return set;
  };
  const expect = function (actual) {
    const api = {};
    const positive = assertionSet(actual, false, api);
    const negative = assertionSet(actual, true, api);
    positive.not = negative;
    api.to = positive;
    api.not = negative;
    api.deep = positive.deep;
    api.be = positive.be;
    api.ok = positive.be.ok;
    api.and = positive;
    api.that = positive;
    api.which = positive;
    api.is = positive;
    api.have = positive.have;
    api.has = positive.have;
    api.with = positive;
    api.within = positive.within;
    api.closeTo = positive.closeTo;
    api.instanceOf = positive.instanceOf;
    api.oneOf = positive.oneOf;
    api.satisfy = positive.satisfy;
    api.match = positive.match;
    return api;
  };
  const requestBody = {
    mode: 'raw',
    raw: ctx.request.body || '',
    update: function (value) {
      if (typeof value === 'string') { requestBody.raw = value; return; }
      if (!value || typeof value !== 'object') throw new Error('pm.request.body.update expects a string or an object with raw, urlencoded or graphql');
      if (typeof value.raw === 'string') { requestBody.raw = value.raw; return; }
      if (Array.isArray(value.urlencoded)) {
        requestBody.raw = value.urlencoded.map(function (entry) {
          return encodeURIComponent(String(entry.key)) + '=' + encodeURIComponent(String(entry.value === undefined ? '' : entry.value));
        }).join('&');
        return;
      }
      if (value.graphql && typeof value.graphql === 'object') {
        requestBody.raw = JSON.stringify({ query: value.graphql.query || '', variables: value.graphql.variables || {} });
        return;
      }
      throw new Error('pm.request.body.update could not recognise the body shape');
    },
    toString: function () { return requestBody.raw; }
  };
  // Environment and global scopes share their semantics, including which keys the host may write
  // back: a snapshot alone cannot tell a deleted key from one the script never touched.
  const scopeApi = function (store, setMap, unsetMap) {
    return {
      set: function (key, value) {
        const name = String(key);
        store[name] = String(value);
        setMap[name] = true;
        delete unsetMap[name];
      },
      get: function (key) { return store[String(key)] === undefined ? '' : store[String(key)]; },
      has: function (key) { return store[String(key)] !== undefined; },
      unset: function (key) {
        const name = String(key);
        delete store[name];
        unsetMap[name] = true;
        delete setMap[name];
      },
      toObject: function () { return Object.assign({}, store); }
    };
  };
  const info = Object.assign({
    eventName: 'prerequest',
    iteration: 0,
    iterationCount: 1,
    requestName: '',
    requestId: ''
  }, ctx.info || {});
  const pm = {
    environment: scopeApi(env, envSet, envUnset),
    globals: scopeApi(globals, globalSet, globalUnset),
    collectionVariables: scopeApi(collectionVariables, collectionSet, collectionUnset),
    variables: {
      set: function (key, value) { vars[String(key)] = String(value); varsSet[String(key)] = true; delete varsUnset[String(key)]; },
      get: function (key) {
        const name = String(key);
        const fromVars = lookupRecord(vars, name);
        if (fromVars !== undefined) return fromVars;
        const fromEnv = lookupRecord(env, name);
        if (fromEnv !== undefined) return fromEnv;
        const fromCollection = lookupRecord(collectionVariables, name);
        if (fromCollection !== undefined) return fromCollection;
        const fromGlobals = lookupRecord(globals, name);
        return fromGlobals === undefined ? '' : fromGlobals;
      },
      has: function (key) {
        const name = String(key);
        return lookupRecord(vars, name) !== undefined || lookupRecord(env, name) !== undefined || lookupRecord(collectionVariables, name) !== undefined || lookupRecord(globals, name) !== undefined;
      },
      unset: function (key) {
        const name = String(key);
        const existing = Object.keys(vars).find((entry) => entry.toLowerCase() === name.toLowerCase());
        if (existing !== undefined) { delete vars[existing]; varsUnset[existing] = true; delete varsSet[existing]; }
      },
      toObject: function () {
        return Object.assign({}, globals, collectionVariables, env, vars);
      }
    },
    info: info,
    // The data-file row only: a column that shares its name with an environment variable stays
    // readable under each scope without one silently overwriting the other.
    iterationData: {
      get: function (key) { return iterationData[String(key)] === undefined ? '' : iterationData[String(key)]; },
      has: function (key) { return iterationData[String(key)] !== undefined; },
      toObject: function () { return Object.assign({}, iterationData); }
    },
    request: { method: ctx.request.method, url: ctx.request.url, body: requestBody, headers: headerApi, params: paramApi },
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
      body: requestBody.raw,
      variables: vars,
      env: env,
      globals: globals,
      collectionVariables: collectionVariables,
      envSet: Object.keys(envSet),
      envUnset: Object.keys(envUnset),
      globalSet: Object.keys(globalSet),
      globalUnset: Object.keys(globalUnset),
      collectionSet: Object.keys(collectionSet),
      collectionUnset: Object.keys(collectionUnset),
      varsSet: Object.keys(varsSet),
      varsUnset: Object.keys(varsUnset),
      tests: tests,
      logs: logs,
      logsTruncated: logsTruncated
    };
  };
})();`

export interface ScriptVmResult {
  headers?: KeyValue[]
  params?: KeyValue[]
  /** The raw body after `pm.request.body.update`; the host keeps it only when the script changed it. */
  body?: string
  variables: Record<string, string>
  env: Record<string, string>
  globals: Record<string, string>
  collectionVariables: Record<string, string>
  tests: TestResult[]
  logs: ScriptLog[]
  logsTruncated: boolean
  /** Keys pm.environment.set named; the environment snapshot alone cannot tell them from untouched keys. */
  envSetKeys: string[]
  /** Keys pm.environment.unset named; a snapshot that merely lacks a key is not a deletion. */
  envUnsetKeys: string[]
  /** Keys pm.globals.set named; same contract as envSetKeys for the workspace globals table. */
  globalSetKeys: string[]
  /** Keys pm.globals.unset named; same contract as envUnsetKeys for the workspace globals table. */
  globalUnsetKeys: string[]
  /** Keys pm.collectionVariables.set named. */
  collectionSetKeys: string[]
  /** Keys pm.collectionVariables.unset named. */
  collectionUnsetKeys: string[]
  /** Keys pm.variables.set named; these are local to the current run/request. */
  variableSetKeys: string[]
  /** Keys pm.variables.unset named. */
  variableUnsetKeys: string[]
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

function emptyResult(error?: string): ScriptVmResult {
  return {
    variables: {},
    env: {},
    globals: {},
    collectionVariables: {},
    tests: [],
    logs: [],
    logsTruncated: false,
    envSetKeys: [],
    envUnsetKeys: [],
    globalSetKeys: [],
    globalUnsetKeys: [],
    collectionSetKeys: [],
    collectionUnsetKeys: [],
    variableSetKeys: [],
    variableUnsetKeys: [],
    ...(error !== undefined ? { error } : {}),
  }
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
      return emptyResult(errorMessage)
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
      return emptyResult(errorMessage || String(dumped?.message ?? 'script result could not be read'))
    }
    const text = context.getString(collected.value)
    collected.value.dispose()
    const parsed = JSON.parse(text) as {
      headers?: KeyValue[]
      params?: KeyValue[]
      body?: string
      variables?: Record<string, string>
      env?: Record<string, string>
      globals?: Record<string, string>
      collectionVariables?: Record<string, string>
      tests?: TestResult[]
      logs?: ScriptLog[]
      logsTruncated?: boolean
      envSet?: string[]
      envUnset?: string[]
      globalSet?: string[]
      globalUnset?: string[]
      collectionSet?: string[]
      collectionUnset?: string[]
      varsSet?: string[]
      varsUnset?: string[]
    }
    return {
      headers: parsed.headers,
      params: parsed.params,
      body: parsed.body,
      variables: parsed.variables ?? {},
      env: parsed.env ?? {},
      globals: parsed.globals ?? {},
      collectionVariables: parsed.collectionVariables ?? {},
      tests: parsed.tests ?? [],
      logs: parsed.logs ?? [],
      logsTruncated: parsed.logsTruncated === true,
      envSetKeys: parsed.envSet ?? [],
      envUnsetKeys: parsed.envUnset ?? [],
      globalSetKeys: parsed.globalSet ?? [],
      globalUnsetKeys: parsed.globalUnset ?? [],
      collectionSetKeys: parsed.collectionSet ?? [],
      collectionUnsetKeys: parsed.collectionUnset ?? [],
      variableSetKeys: parsed.varsSet ?? [],
      variableUnsetKeys: parsed.varsUnset ?? [],
      error: errorMessage || undefined,
    }
  } catch (error) {
    return emptyResult(`${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    context.dispose()
    runtime.dispose()
  }
}
