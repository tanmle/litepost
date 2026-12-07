import type {
  HttpResponsePayload,
  ScriptLogEntry,
  ScriptRunResult,
  ScriptTestResult,
} from './types';

export interface ScriptEnvAdapter {
  getVar: (key: string) => string | undefined;
  setVar: (key: string, value: string) => void;
  unsetVar?: (key: string) => void;
}

class SkipRequestSignal {
  readonly isSkipSignal = true;
}

function formatLogArg(arg: unknown): string {
  if (arg === undefined) return 'undefined';
  if (arg === null) return 'null';
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'number' || typeof arg === 'boolean') return String(arg);
  if (arg instanceof Error) return arg.message || String(arg);
  try {
    return JSON.stringify(arg, null, 2);
  } catch {
    return String(arg);
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) =>
    deepEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k]
    )
  );
}

function createExpect(actual: unknown, msgPrefix?: string, negated = false) {
  const prefix = msgPrefix ? `${msgPrefix}: ` : '';
  const check = (cond: boolean, failMsg: string) => {
    const ok = negated ? !cond : cond;
    if (!ok) {
      throw new Error(`${prefix}${negated ? 'not ' : ''}${failMsg}`);
    }
  };

  const api: any = {
    a(type: string) {
      const t = type.toLowerCase();
      const actualType = Array.isArray(actual)
        ? 'array'
        : actual === null
          ? 'null'
          : typeof actual;
      check(actualType === t, `expected ${formatLogArg(actual)} to be a ${type}`);
      return api;
    },
    an(type: string) {
      return api.a(type);
    },
    eql(expected: unknown) {
      check(
        deepEqual(actual, expected),
        `expected ${formatLogArg(actual)} to deeply equal ${formatLogArg(expected)}`
      );
      return api;
    },
    equal(expected: unknown) {
      check(
        actual === expected,
        `expected ${formatLogArg(actual)} to equal ${formatLogArg(expected)}`
      );
      return api;
    },
    include(item: unknown) {
      const ok =
        typeof actual === 'string'
          ? actual.includes(String(item))
          : Array.isArray(actual)
            ? actual.some((x) => deepEqual(x, item))
            : false;
      check(ok, `expected ${formatLogArg(actual)} to include ${formatLogArg(item)}`);
      return api;
    },
    within(min: number, max: number) {
      const n = Number(actual);
      check(
        !Number.isNaN(n) && n >= min && n <= max,
        `expected ${formatLogArg(actual)} to be within ${min}..${max}`
      );
      return api;
    },
    get to() {
      return api;
    },
    get be() {
      return api;
    },
    get have() {
      return api;
    },
    get not() {
      return createExpect(actual, msgPrefix, !negated);
    },
    get true() {
      check(actual === true, `expected ${formatLogArg(actual)} to be true`);
      return api;
    },
    get false() {
      check(actual === false, `expected ${formatLogArg(actual)} to be false`);
      return api;
    },
    get ok() {
      check(Boolean(actual), `expected ${formatLogArg(actual)} to be truthy`);
      return api;
    },
    get exist() {
      check(
        actual !== null && actual !== undefined,
        `expected value to exist`
      );
      return api;
    },
  };

  return api;
}

export function runRequestScript(
  code: string,
  phase: 'prerequest' | 'test',
  envAdapter: ScriptEnvAdapter,
  response?: HttpResponsePayload
): ScriptRunResult {
  const trimmed = code.trim();
  if (!trimmed) {
    return { skipped: false, logs: [], tests: [], updatedVars: [] };
  }

  const logs: ScriptLogEntry[] = [];
  const tests: ScriptTestResult[] = [];
  const updatedMap = new Map<string, string>();
  let skipped = false;

  const varStore = {
    get(key: string): string | undefined {
      return envAdapter.getVar(key);
    },
    set(key: string, value: unknown): void {
      const str = value === undefined || value === null ? '' : String(value);
      envAdapter.setVar(key, str);
      updatedMap.set(key, str);
    },
    unset(key: string): void {
      envAdapter.unsetVar?.(key);
      updatedMap.delete(key);
    },
    has(key: string): boolean {
      return envAdapter.getVar(key) !== undefined;
    },
  };

  const scriptConsole = {
    log: (...args: unknown[]) =>
      logs.push({ level: 'log', message: args.map(formatLogArg).join(' ') }),
    info: (...args: unknown[]) =>
      logs.push({ level: 'log', message: args.map(formatLogArg).join(' ') }),
    warn: (...args: unknown[]) =>
      logs.push({ level: 'warn', message: args.map(formatLogArg).join(' ') }),
    error: (...args: unknown[]) =>
      logs.push({ level: 'error', message: args.map(formatLogArg).join(' ') }),
    table: (data: unknown) =>
      logs.push({ level: 'log', message: formatLogArg(data) }),
  };

  const runTest = (name: string, fn: () => void) => {
    try {
      fn();
      tests.push({ name: String(name), passed: true });
    } catch (err) {
      tests.push({
        name: String(name),
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  let cachedJson: unknown = undefined;
  let jsonParsed = false;

  const headerMap = new Map<string, string>();
  if (response) {
    for (const h of response.headers) {
      headerMap.set(h.key.toLowerCase(), h.value);
    }
  }

  const pmResponse = response
    ? {
        code: response.status,
        status: response.status_text,
        responseTime: response.duration_ms,
        text: () => response.body,
        json: () => {
          if (!jsonParsed) {
            cachedJson = JSON.parse(response.body);
            jsonParsed = true;
          }
          return cachedJson;
        },
        headers: {
          get: (name: string) => headerMap.get(String(name).toLowerCase()),
          has: (name: string) => headerMap.has(String(name).toLowerCase()),
        },
        to: {
          have: {
            status(expected: number) {
              if (response.status !== expected) {
                throw new Error(
                  `expected response to have status ${expected} but got ${response.status}`
                );
              }
            },
          },
        },
      }
    : undefined;

  const pm = {
    collectionVariables: varStore,
    environment: varStore,
    variables: varStore,
    globals: varStore,
    test: runTest,
    expect: createExpect,
    response: pmResponse,
    execution: {
      skipRequest() {
        skipped = true;
        throw new SkipRequestSignal();
      },
    },
  };

  const easyRes = pmResponse
    ? {
        status: response!.status,
        statusText: response!.status_text,
        durationMs: response!.duration_ms,
        text: pmResponse.text,
        json: pmResponse.json,
        headers: pmResponse.headers,
      }
    : undefined;

  const easySkip = () => {
    skipped = true;
    throw new SkipRequestSignal();
  };

  let error: string | undefined;
  try {
    const fn = new Function(
      'pm',
      'console',
      'env',
      'res',
      'skip',
      'test',
      'expect',
      `"use strict";\n${trimmed}`
    );
    fn(pm, scriptConsole, varStore, easyRes, easySkip, runTest, createExpect);
  } catch (err) {
    if (err instanceof SkipRequestSignal || (err as any)?.isSkipSignal) {
      skipped = true;
    } else {
      error = err instanceof Error ? err.message : String(err);
      logs.push({ level: 'error', message: `Script error (${phase}): ${error}` });
    }
  }

  return {
    skipped,
    logs,
    tests,
    updatedVars: Array.from(updatedMap.entries()).map(([key, value]) => ({
      key,
      value,
    })),
    error,
  };
}
