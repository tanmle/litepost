import type {
  AuthConfig,
  BodyConfig,
  HttpMethod,
  KeyValueRow,
  MultipartFieldRow,
  RequestDraft,
} from './types';

export type PostmanParseResult =
  | {
      kind: 'collection';
      projectName: string;
      folders: string[];
      requests: RequestDraft[];
      variables: KeyValueRow[];
    }
  | {
      kind: 'environment';
      envName: string;
      variables: KeyValueRow[];
    };

const SUPPORTED_METHODS: HttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
];

function normalizeMethod(raw: unknown): HttpMethod {
  const upper = String(raw || 'GET').trim().toUpperCase();
  if (SUPPORTED_METHODS.includes(upper as HttpMethod)) {
    return upper as HttpMethod;
  }
  return 'GET';
}

/** Read a field from either Postman v2.1 array (`[{ key, value }]`) or v2.0 object (`{ key: value }`). */
function readPostmanAuthField(section: any, fieldKey: string): string {
  if (!section) return '';
  if (Array.isArray(section)) {
    const found = section.find((entry) => entry && entry.key === fieldKey);
    return found && found.value !== undefined ? String(found.value) : '';
  }
  if (typeof section === 'object' && section[fieldKey] !== undefined) {
    return String(section[fieldKey]);
  }
  return '';
}

interface ParsedPostmanAuth {
  auth: AuthConfig;
  apiKeyHeader?: KeyValueRow;
  apiKeyQuery?: KeyValueRow;
}

function parsePostmanAuth(rawAuth: any, fallback: ParsedPostmanAuth): ParsedPostmanAuth {
  if (!rawAuth || typeof rawAuth !== 'object' || !rawAuth.type) {
    return fallback;
  }
  const type = String(rawAuth.type).toLowerCase();
  if (type === 'noauth') {
    return { auth: { type: 'none' } };
  }
  if (type === 'bearer') {
    const token = readPostmanAuthField(rawAuth.bearer, 'token');
    return { auth: { type: 'bearer', token } };
  }
  if (type === 'basic') {
    return {
      auth: {
        type: 'basic',
        username: readPostmanAuthField(rawAuth.basic, 'username'),
        password: readPostmanAuthField(rawAuth.basic, 'password'),
      },
    };
  }
  if (type === 'apikey') {
    const key = readPostmanAuthField(rawAuth.apikey, 'key');
    const value = readPostmanAuthField(rawAuth.apikey, 'value');
    const placement = readPostmanAuthField(rawAuth.apikey, 'in').toLowerCase() || 'header';
    if (!key) return { auth: { type: 'none' } };
    const row: KeyValueRow = { key, value, enabled: true };
    return placement === 'query'
      ? { auth: { type: 'none' }, apiKeyQuery: row }
      : { auth: { type: 'none' }, apiKeyHeader: row };
  }
  return fallback;
}

function parsePostmanUrl(rawUrl: any): { url: string; params: KeyValueRow[] } {
  if (!rawUrl) return { url: '', params: [] };

  if (typeof rawUrl === 'string') {
    const qIdx = rawUrl.indexOf('?');
    if (qIdx === -1) return { url: rawUrl, params: [] };
    const base = rawUrl.slice(0, qIdx);
    const queryStr = rawUrl.slice(qIdx + 1);
    const params: KeyValueRow[] = [];
    queryStr.split('&').forEach((part) => {
      if (!part) return;
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) {
        params.push({ key: decodeURIComponentSafe(part), value: '', enabled: true });
      } else {
        params.push({
          key: decodeURIComponentSafe(part.slice(0, eqIdx)),
          value: decodeURIComponentSafe(part.slice(eqIdx + 1)),
          enabled: true,
        });
      }
    });
    return { url: base, params };
  }

  const params: KeyValueRow[] = Array.isArray(rawUrl.query)
    ? rawUrl.query
        .filter((q: any) => q && (q.key !== undefined || q.value !== undefined))
        .map((q: any) => ({
          key: String(q.key || ''),
          value: String(q.value ?? ''),
          enabled: q.disabled !== true,
        }))
    : [];

  let baseUrl = '';
  if (typeof rawUrl.raw === 'string' && rawUrl.raw.trim()) {
    const rawStr = rawUrl.raw.trim();
    const qIdx = rawStr.indexOf('?');
    baseUrl = qIdx !== -1 && params.length > 0 ? rawStr.slice(0, qIdx) : rawStr;
  } else {
    const protocol = rawUrl.protocol ? `${String(rawUrl.protocol)}://` : '';
    const host = Array.isArray(rawUrl.host)
      ? rawUrl.host.join('.')
      : String(rawUrl.host || '');
    const path = Array.isArray(rawUrl.path)
      ? rawUrl.path.join('/')
      : String(rawUrl.path || '');
    const joinedPath = path ? (path.startsWith('/') ? path : `/${path}`) : '';
    baseUrl = `${protocol}${host}${joinedPath}`;
  }

  return { url: baseUrl, params };
}

function decodeURIComponentSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function parsePostmanBody(
  rawBody: any,
  headers: KeyValueRow[],
  createId: () => string
): BodyConfig {
  if (!rawBody || typeof rawBody !== 'object') return { type: 'none' };
  const mode = String(rawBody.mode || '').toLowerCase();

  if (mode === 'raw') {
    const content = String(rawBody.raw ?? '');
    const lang = String(rawBody.options?.raw?.language || '').toLowerCase();
    const ctHeader = headers
      .find((h) => h.enabled && h.key.toLowerCase() === 'content-type')
      ?.value.toLowerCase();

    if (lang === 'json' || ctHeader?.includes('json')) {
      return { type: 'json', content };
    }
    if (!lang && content.trim()) {
      try {
        const parsed = JSON.parse(content);
        if (parsed !== null && typeof parsed === 'object') {
          return { type: 'json', content };
        }
      } catch {
        // treat as plain raw body
      }
    }
    return {
      type: 'raw',
      content,
      content_type: ctHeader || 'text/plain',
    };
  }

  if (mode === 'urlencoded' && Array.isArray(rawBody.urlencoded)) {
    const fields: KeyValueRow[] = rawBody.urlencoded.map((row: any) => ({
      key: String(row?.key || ''),
      value: String(row?.value ?? ''),
      enabled: row?.disabled !== true,
    }));
    return { type: 'urlencoded', fields };
  }

  if (mode === 'formdata' && Array.isArray(rawBody.formdata)) {
    const fields: MultipartFieldRow[] = rawBody.formdata.map((row: any) => {
      const isFile = String(row?.type || '').toLowerCase() === 'file';
      const srcVal = Array.isArray(row?.src) ? row.src[0] : row?.src;
      return {
        id: createId(),
        key: String(row?.key || ''),
        value: isFile ? String(srcVal || '') : String(row?.value ?? ''),
        fieldType: isFile ? 'file' : 'text',
        fileName: isFile && srcVal ? String(srcVal).split(/[\\/]/).pop() : undefined,
        enabled: row?.disabled !== true,
      };
    });
    return { type: 'multipart', fields };
  }

  return { type: 'none' };
}

function parsePostmanEvents(rawEvents: unknown): {
  preRequestScript?: string;
  postResponseScript?: string;
} {
  if (!Array.isArray(rawEvents)) return {};
  const preParts: string[] = [];
  const testParts: string[] = [];

  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const listen = String(ev.listen || '').toLowerCase();
    const exec = ev.script?.exec;
    const code = Array.isArray(exec)
      ? exec.map((line: unknown) => String(line ?? '')).join('\n')
      : typeof exec === 'string'
        ? exec
        : '';
    if (!code.trim()) continue;
    if (listen === 'prerequest') {
      preParts.push(code);
    } else if (listen === 'test') {
      testParts.push(code);
    }
  }

  return {
    preRequestScript: preParts.length > 0 ? preParts.join('\n') : undefined,
    postResponseScript: testParts.length > 0 ? testParts.join('\n') : undefined,
  };
}

function parsePostmanVariables(vars: unknown): KeyValueRow[] {
  if (!Array.isArray(vars)) return [];
  return vars
    .filter((v: any) => v && String(v.key || '').trim() !== '')
    .map((v: any) => ({
      key: String(v.key).trim(),
      value: String(v.value ?? ''),
      enabled: v.disabled !== true && v.enabled !== false,
      isSecret: String(v.type || '').toLowerCase() === 'secret',
    }));
}

export function parsePostmanJson(
  rawJson: string,
  createId: () => string
): PostmanParseResult {
  let doc: any;
  try {
    doc = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON in Postman file.');
  }

  if (!doc || typeof doc !== 'object') {
    throw new Error('Not a valid Postman JSON file.');
  }

  // Detect Postman Environment JSON
  if (
    doc._postman_variable_scope === 'environment' ||
    (Array.isArray(doc.values) && typeof doc.name === 'string' && !Array.isArray(doc.item))
  ) {
    return {
      kind: 'environment',
      envName: String(doc.name || 'Postman Env').trim(),
      variables: parsePostmanVariables(doc.values),
    };
  }

  // Detect legacy Postman Collection v1
  if (!Array.isArray(doc.item) && Array.isArray(doc.requests)) {
    throw new Error(
      'Postman Collection v1 is not supported. Please export as Collection v2.1 from Postman.'
    );
  }

  if (!Array.isArray(doc.item)) {
    throw new Error('Not a valid Postman Collection v2.0 / v2.1 JSON (missing "item").');
  }

  const projectName = String(doc.info?.name || doc.name || 'Postman Collection').trim();
  const folderSet = new Set<string>();
  const requests: RequestDraft[] = [];
  const rootAuth = parsePostmanAuth(doc.auth, { auth: { type: 'none' } });

  function walkItems(
    items: any[],
    folderPath: string,
    inheritedAuth: ParsedPostmanAuth
  ): void {
    items.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;

      // Folder node
      if (Array.isArray(entry.item)) {
        const name = String(entry.name || 'Folder').trim();
        const nextFolder = folderPath ? `${folderPath} / ${name}` : name;
        folderSet.add(nextFolder);
        const folderAuth = parsePostmanAuth(entry.auth, inheritedAuth);
        walkItems(entry.item, nextFolder, folderAuth);
        return;
      }

      // Request node
      if (!entry.request) return;
      const req =
        typeof entry.request === 'string'
          ? { method: 'GET', url: entry.request }
          : entry.request;

      const reqAuth = parsePostmanAuth(req.auth, inheritedAuth);
      const { url, params } = parsePostmanUrl(req.url);
      const headers: KeyValueRow[] = Array.isArray(req.header)
        ? req.header
            .filter((h: any) => h && (h.key !== undefined || h.value !== undefined))
            .map((h: any) => ({
              key: String(h.key || ''),
              value: String(h.value ?? ''),
              enabled: h.disabled !== true,
            }))
        : [];

      if (
        reqAuth.apiKeyHeader &&
        !headers.some((h) => h.key.toLowerCase() === reqAuth.apiKeyHeader!.key.toLowerCase())
      ) {
        headers.push(reqAuth.apiKeyHeader);
      }
      if (
        reqAuth.apiKeyQuery &&
        !params.some((p) => p.key.toLowerCase() === reqAuth.apiKeyQuery!.key.toLowerCase())
      ) {
        params.push(reqAuth.apiKeyQuery);
      }

      const body = parsePostmanBody(req.body, headers, createId);
      const { preRequestScript, postResponseScript } = parsePostmanEvents(entry.event);
      const draft: RequestDraft = {
        id: createId(),
        name: String(entry.name || url || 'Untitled Request').trim(),
        folder: folderPath || undefined,
        method: normalizeMethod(req.method),
        url,
        params,
        headers,
        auth: reqAuth.auth,
        body,
        preRequestScript,
        postResponseScript,
        timeout_ms: 30000,
        updatedAt: Date.now(),
      };
      requests.push(draft);
    });
  }

  walkItems(doc.item, '', rootAuth);

  return {
    kind: 'collection',
    projectName,
    folders: Array.from(folderSet),
    requests,
    variables: parsePostmanVariables(doc.variable),
  };
}
