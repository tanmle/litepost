import type { AuthConfig, BodyConfig, HttpMethod, KeyValueRow, RequestDraft } from './types';

const BROWSER_NOISE_HEADERS = new Set([
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-ch-ua-arch',
  'sec-ch-ua-bitness',
  'sec-ch-ua-full-version',
  'sec-ch-ua-full-version-list',
  'sec-ch-ua-model',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-fetch-user',
  'user-agent',
  'connection',
  'accept-encoding',
  'accept-language',
  'origin',
  'referer',
  'host',
  'content-length',
  'priority',
  'upgrade-insecure-requests',
  'cache-control',
  'pragma',
  'dnt',
  'te',
]);

const VALID_METHODS = new Set<HttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

function tokenizeCmdCurl(input: string): string[] {
  const joined = input.replace(/\^\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let i = 0;

  while (i < joined.length) {
    while (i < joined.length && /\s/.test(joined[i])) i++;
    if (i >= joined.length) break;

    let token = '';
    let inQuotes = false;

    while (i < joined.length) {
      const ch = joined[i];
      if (!inQuotes && /\s/.test(ch)) {
        break;
      }

      if (!inQuotes) {
        if (ch === '^' && joined[i + 1] === '"') {
          inQuotes = true;
          i += 2;
          continue;
        }
        if (ch === '"') {
          inQuotes = true;
          i += 1;
          continue;
        }
        if (ch === '^' && i + 1 < joined.length) {
          token += joined[i + 1];
          i += 2;
          continue;
        }
        token += ch;
        i += 1;
      } else {
        // Inside CMD quotes: ^\^" -> literal "
        if (joined.slice(i, i + 4) === '^\\^"') {
          token += '"';
          i += 4;
          continue;
        }
        if (ch === '\\' && joined[i + 1] === '"') {
          token += '"';
          i += 2;
          continue;
        }
        if (ch === '^' && joined[i + 1] === '"') {
          inQuotes = false;
          i += 2;
          continue;
        }
        if (ch === '"') {
          inQuotes = false;
          i += 1;
          continue;
        }
        if (ch === '^' && i + 1 < joined.length) {
          token += joined[i + 1];
          i += 2;
          continue;
        }
        token += ch;
        i += 1;
      }
    }

    tokens.push(token);
  }

  return tokens;
}

function tokenizeBashCurl(input: string): string[] {
  const joined = input.replace(/\\\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let i = 0;

  while (i < joined.length) {
    while (i < joined.length && /\s/.test(joined[i])) i++;
    if (i >= joined.length) break;

    let token = '';
    while (i < joined.length && !/\s/.test(joined[i])) {
      const ch = joined[i];
      if (ch === '$' && joined[i + 1] === "'") {
        i += 2;
        while (i < joined.length && joined[i] !== "'") {
          if (joined[i] === '\\' && i + 1 < joined.length) {
            const esc = joined[i + 1];
            if (esc === 'n') token += '\n';
            else if (esc === 'r') token += '\r';
            else if (esc === 't') token += '\t';
            else token += esc;
            i += 2;
          } else {
            token += joined[i++];
          }
        }
        i += 1; // closing '
      } else if (ch === "'") {
        i += 1;
        while (i < joined.length && joined[i] !== "'") {
          token += joined[i++];
        }
        i += 1;
      } else if (ch === '"') {
        i += 1;
        while (i < joined.length && joined[i] !== '"') {
          if (joined[i] === '\\' && i + 1 < joined.length) {
            const esc = joined[i + 1];
            if (esc === '"' || esc === '\\' || esc === '$') {
              token += esc;
            } else if (esc === 'n') {
              token += '\n';
            } else if (esc === 't') {
              token += '\t';
            } else {
              token += '\\' + esc;
            }
            i += 2;
          } else {
            token += joined[i++];
          }
        }
        i += 1;
      } else if (ch === '\\' && i + 1 < joined.length) {
        token += joined[i + 1];
        i += 2;
      } else {
        token += ch;
        i += 1;
      }
    }
    tokens.push(token);
  }

  return tokens;
}

export function replaceMatchingEnvVars(
  input: string,
  envMap?: Record<string, string>
): string {
  if (!input || !envMap) return input;
  let result = input;
  const entries = Object.entries(envMap)
    .map(([k, v]) => [k, v.trim().replace(/\/+$/, '')] as const)
    .filter(([, v]) => v.length >= 5)
    .sort((a, b) => b[1].length - a[1].length);

  for (const [envKey, envVal] of entries) {
    if (result.includes(envVal)) {
      result = result.split(envVal).join(`{{${envKey}}}`);
    }
  }
  return result;
}

export function isCurlCommand(text: string): boolean {
  return /^\s*curl(?:\.exe)?\s+/i.test(text);
}

export interface ParsedCurlOptions {
  filterBrowserHeaders?: boolean;
  envMap?: Record<string, string>;
}

export function parseCurlToDraft(
  rawCurl: string,
  createId: () => string,
  options: ParsedCurlOptions = { filterBrowserHeaders: true }
): RequestDraft {
  const trimmed = rawCurl.trim();
  if (!trimmed) {
    throw new Error('cURL command is empty.');
  }

  const isCmdFormat = /\^\r?\n|\^"/.test(trimmed);
  const tokens = isCmdFormat ? tokenizeCmdCurl(trimmed) : tokenizeBashCurl(trimmed);

  if (tokens.length === 0) {
    throw new Error('Could not parse cURL tokens.');
  }

  let idx = 0;
  if (/^curl(?:\.exe)?$/i.test(tokens[0])) {
    idx = 1;
  }

  let explicitMethod: HttpMethod | null = null;
  let forceGet = false;
  let url = '';
  const rawHeaders: { key: string; value: string }[] = [];
  const dataParts: string[] = [];
  const urlencodedParts: string[] = [];
  let auth: AuthConfig = { type: 'none' };

  const takeValue = (flag: string): string | undefined => {
    const eqIdx = flag.indexOf('=');
    if (eqIdx !== -1) {
      return flag.slice(eqIdx + 1);
    }
    if (idx + 1 < tokens.length) {
      idx += 1;
      return tokens[idx];
    }
    return undefined;
  };

  for (; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    const flagName = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;

    if (flagName === '-X' || flagName === '--request') {
      const m = takeValue(tok)?.toUpperCase() as HttpMethod | undefined;
      if (m && VALID_METHODS.has(m)) {
        explicitMethod = m;
      }
    } else if (flagName === '--url') {
      const u = takeValue(tok);
      if (u) url = u;
    } else if (flagName === '-H' || flagName === '--header') {
      const h = takeValue(tok);
      if (h) {
        const colon = h.indexOf(':');
        if (colon > 0) {
          rawHeaders.push({
            key: h.slice(0, colon).trim(),
            value: h.slice(colon + 1).trim(),
          });
        }
      }
    } else if (
      flagName === '-d' ||
      flagName === '--data' ||
      flagName === '--data-raw' ||
      flagName === '--data-binary' ||
      flagName === '--data-ascii'
    ) {
      const d = takeValue(tok);
      if (d !== undefined) dataParts.push(d);
    } else if (flagName === '--data-urlencode') {
      const d = takeValue(tok);
      if (d !== undefined) urlencodedParts.push(d);
    } else if (flagName === '-u' || flagName === '--user') {
      const u = takeValue(tok);
      if (u) {
        const colon = u.indexOf(':');
        auth =
          colon === -1
            ? { type: 'basic', username: u, password: '' }
            : { type: 'basic', username: u.slice(0, colon), password: u.slice(colon + 1) };
      }
    } else if (flagName === '-G' || flagName === '--get') {
      forceGet = true;
    } else if (flagName === '-I' || flagName === '--head') {
      explicitMethod = 'HEAD';
    } else if (
      flagName === '-A' ||
      flagName === '--user-agent' ||
      flagName === '-e' ||
      flagName === '--referer'
    ) {
      const val = takeValue(tok);
      if (val && !options.filterBrowserHeaders) {
        rawHeaders.push({
          key: flagName === '-A' || flagName === '--user-agent' ? 'User-Agent' : 'Referer',
          value: val,
        });
      }
    } else if (flagName === '-b' || flagName === '--cookie') {
      const val = takeValue(tok);
      if (val) {
        rawHeaders.push({ key: 'Cookie', value: val });
      }
    } else if (!tok.startsWith('-')) {
      if (!url) {
        url = tok;
      }
    }
  }

  if (!url) {
    throw new Error('No URL found in cURL command.');
  }

  // Extract query params from URL
  const params: KeyValueRow[] = [];
  const qIdx = url.indexOf('?');
  if (qIdx !== -1) {
    const sp = new URLSearchParams(url.slice(qIdx + 1));
    sp.forEach((value, key) => {
      params.push({ key, value, enabled: true });
    });
  }
  if (params.length === 0) {
    params.push({ key: '', value: '', enabled: true });
  }

  // Process headers & extract Authorization
  let contentType = '';
  const headers: KeyValueRow[] = [];
  const filterNoise = options.filterBrowserHeaders !== false;

  for (const h of rawHeaders) {
    const lower = h.key.toLowerCase();
    if (lower === 'content-type') {
      contentType = h.value;
    }
    if (lower === 'authorization') {
      if (/^bearer\s+/i.test(h.value)) {
        auth = { type: 'bearer', token: h.value.replace(/^bearer\s+/i, '').trim() };
        continue;
      }
      if (/^basic\s+/i.test(h.value)) {
        try {
          const decoded = atob(h.value.replace(/^basic\s+/i, '').trim());
          const colon = decoded.indexOf(':');
          auth =
            colon === -1
              ? { type: 'basic', username: decoded, password: '' }
              : {
                  type: 'basic',
                  username: decoded.slice(0, colon),
                  password: decoded.slice(colon + 1),
                };
          continue;
        } catch {
          // keep raw header if base64 fails
        }
      }
    }
    if (filterNoise && BROWSER_NOISE_HEADERS.has(lower)) {
      continue;
    }
    headers.push({ key: h.key, value: h.value, enabled: true });
  }

  if (headers.length === 0) {
    headers.push({ key: '', value: '', enabled: true });
  }

  // Resolve body
  let body: BodyConfig = { type: 'none' };
  if (urlencodedParts.length > 0) {
    const fields: KeyValueRow[] = [];
    for (const part of urlencodedParts) {
      const sp = new URLSearchParams(part);
      sp.forEach((value, key) => fields.push({ key, value, enabled: true }));
    }
    body = {
      type: 'urlencoded',
      fields: fields.length > 0 ? fields : [{ key: '', value: '', enabled: true }],
    };
  } else if (dataParts.length > 0) {
    const combined = dataParts.join('&');
    const ctLower = contentType.toLowerCase();
    if (ctLower.includes('application/x-www-form-urlencoded')) {
      const fields: KeyValueRow[] = [];
      const sp = new URLSearchParams(combined);
      sp.forEach((value, key) => fields.push({ key, value, enabled: true }));
      body = {
        type: 'urlencoded',
        fields: fields.length > 0 ? fields : [{ key: '', value: '', enabled: true }],
      };
    } else {
      let parsedJson: unknown = undefined;
      let isJson = false;
      try {
        parsedJson = JSON.parse(combined);
        isJson = true;
      } catch {
        isJson = ctLower.includes('json');
      }

      if (isJson) {
        const formatted =
          parsedJson !== undefined ? JSON.stringify(parsedJson, null, 2) : combined;
        body = { type: 'json', content: formatted };
      } else {
        body = {
          type: 'raw',
          content: combined,
          content_type: contentType || 'text/plain',
        };
      }
    }
  }

  // Determine final HTTP method
  let method: HttpMethod = 'GET';
  if (forceGet) {
    method = 'GET';
  } else if (explicitMethod) {
    method = explicitMethod;
  } else if (dataParts.length > 0 || urlencodedParts.length > 0) {
    method = 'POST';
  }

  let defaultName = '';
  try {
    const u = new URL(url.startsWith('http') ? url : `http://${url}`);
    defaultName = u.pathname === '/' ? u.host : u.pathname;
  } catch {
    defaultName = url;
  }

  const finalUrl = replaceMatchingEnvVars(url, options.envMap);
  if (options.envMap && auth.type === 'bearer' && auth.token) {
    const bearerToken = auth.token;
    const exactTokenEntry = Object.entries(options.envMap).find(
      ([, v]) => v.trim().length >= 4 && v.trim() === bearerToken
    );
    if (exactTokenEntry) {
      auth = { type: 'bearer', token: `{{${exactTokenEntry[0]}}}` };
    }
  }

  return {
    id: createId(),
    name: defaultName,
    method,
    url: finalUrl,
    params,
    headers,
    auth,
    body,
    extracts: [{ envVar: '', jsonPath: '', enabled: true }],
    timeout_ms: 30_000,
    updatedAt: Date.now(),
  };
}

export type SnippetFormat = 'curl' | 'fetch' | 'powershell';

function shSingleQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

function psSingleQuote(val: string): string {
  return `'${val.replace(/'/g, `''`)}'`;
}

export function generateSnippet(draft: RequestDraft, format: SnippetFormat): string {
  const method = draft.method;
  const rawUrl = draft.url.trim() || 'http://localhost';
  const url = /^https?:\/\//i.test(rawUrl) || rawUrl.startsWith('{{') ? rawUrl : `http://${rawUrl}`;

  const headers: Record<string, string> = {};
  for (const h of draft.headers) {
    if (h.enabled && h.key.trim()) {
      headers[h.key.trim()] = h.value;
    }
  }
  if (draft.auth.type === 'bearer' && draft.auth.token.trim()) {
    headers['Authorization'] = `Bearer ${draft.auth.token.trim()}`;
  } else if (draft.auth.type === 'basic' && draft.auth.username) {
    headers['Authorization'] = `Basic ${btoa(`${draft.auth.username}:${draft.auth.password}`)}`;
  }

  const hasBody = method !== 'GET' && method !== 'HEAD' && draft.body.type !== 'none';

  if (format === 'curl') {
    const lines: string[] = [`curl -X ${method} ${shSingleQuote(url)}`];
    for (const [k, v] of Object.entries(headers)) {
      lines.push(`  -H ${shSingleQuote(`${k}: ${v}`)}`);
    }
    if (hasBody) {
      if (draft.body.type === 'json') {
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          lines.push(`  -H 'Content-Type: application/json'`);
        }
        lines.push(`  -d ${shSingleQuote(draft.body.content)}`);
      } else if (draft.body.type === 'raw') {
        if (
          draft.body.content_type &&
          !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
        ) {
          lines.push(`  -H ${shSingleQuote(`Content-Type: ${draft.body.content_type}`)}`);
        }
        lines.push(`  -d ${shSingleQuote(draft.body.content)}`);
      } else if (draft.body.type === 'urlencoded') {
        for (const f of draft.body.fields) {
          if (f.enabled && f.key.trim()) {
            lines.push(`  --data-urlencode ${shSingleQuote(`${f.key.trim()}=${f.value}`)}`);
          }
        }
      } else if (draft.body.type === 'multipart') {
        for (const f of draft.body.fields) {
          if (!f.enabled || !f.key.trim()) continue;
          if (f.fieldType === 'file') {
            lines.push(`  -F ${shSingleQuote(`${f.key.trim()}=@${f.fileName || 'file.bin'}`)}`);
          } else {
            lines.push(`  -F ${shSingleQuote(`${f.key.trim()}=${f.value}`)}`);
          }
        }
      }
    }
    return lines.join(' \\\n');
  }

  if (format === 'fetch') {
    const opts: Record<string, unknown> = { method };
    const finalHeaders = { ...headers };
    if (hasBody && draft.body.type === 'json') {
      if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        finalHeaders['Content-Type'] = 'application/json';
      }
      opts.body = draft.body.content;
    } else if (hasBody && draft.body.type === 'raw') {
      if (
        draft.body.content_type &&
        !Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')
      ) {
        finalHeaders['Content-Type'] = draft.body.content_type;
      }
      opts.body = draft.body.content;
    } else if (hasBody && draft.body.type === 'urlencoded') {
      finalHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      const sp = new URLSearchParams();
      draft.body.fields
        .filter((f) => f.enabled && f.key.trim())
        .forEach((f) => sp.append(f.key.trim(), f.value));
      opts.body = sp.toString();
    }
    if (Object.keys(finalHeaders).length > 0) {
      opts.headers = finalHeaders;
    }
    return `const res = await fetch(${JSON.stringify(url)}, ${JSON.stringify(opts, null, 2)});\nconst data = await res.json();\nconsole.log(data);`;
  }

  // PowerShell Invoke-RestMethod
  const psLines: string[] = [`Invoke-RestMethod -Uri ${psSingleQuote(url)} -Method ${method}`];
  if (Object.keys(headers).length > 0) {
    const pairs = Object.entries(headers)
      .map(([k, v]) => `  ${psSingleQuote(k)} = ${psSingleQuote(v)}`)
      .join('\n');
    psLines.push(`  -Headers @{\n${pairs}\n}`);
  }
  if (hasBody) {
    if (draft.body.type === 'json') {
      psLines.push(`  -ContentType 'application/json'`);
      psLines.push(`  -Body ${psSingleQuote(draft.body.content)}`);
    } else if (draft.body.type === 'raw') {
      if (draft.body.content_type) {
        psLines.push(`  -ContentType ${psSingleQuote(draft.body.content_type)}`);
      }
      psLines.push(`  -Body ${psSingleQuote(draft.body.content)}`);
    } else if (draft.body.type === 'urlencoded') {
      const pairs = draft.body.fields
        .filter((f) => f.enabled && f.key.trim())
        .map((f) => `  ${psSingleQuote(f.key.trim())} = ${psSingleQuote(f.value)}`)
        .join('\n');
      psLines.push(`  -Body @{\n${pairs}\n}`);
    }
  }
  return psLines.join(" `\n");
}
