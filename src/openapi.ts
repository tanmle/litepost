import type { BodyConfig, HttpMethod, KeyValueRow, RequestDraft } from './types';

interface OpenApiParseResult {
  projectName: string;
  baseUrl: string;
  folders: string[];
  requests: RequestDraft[];
}

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function resolveRef(root: Record<string, any>, ref: string): any {
  if (!ref.startsWith('#/')) return null;
  const parts = ref.slice(2).split('/');
  let curr: any = root;
  for (const p of parts) {
    if (!curr || typeof curr !== 'object') return null;
    curr = curr[p.replace(/~1/g, '/').replace(/~0/g, '~')];
  }
  return curr;
}

function buildSampleFromSchema(
  root: Record<string, any>,
  schema: any,
  depth = 0,
  visited = new Set<string>()
): any {
  if (!schema || typeof schema !== 'object' || depth > 4) return {};

  if (schema.$ref && typeof schema.$ref === 'string') {
    if (visited.has(schema.$ref)) return {};
    const nextVisited = new Set(visited);
    nextVisited.add(schema.$ref);
    const resolved = resolveRef(root, schema.$ref);
    return resolved ? buildSampleFromSchema(root, resolved, depth + 1, nextVisited) : {};
  }

  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const merged: Record<string, any> = {};
    for (const sub of schema.allOf) {
      const val = buildSampleFromSchema(root, sub, depth + 1, visited);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        Object.assign(merged, val);
      }
    }
    return merged;
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return buildSampleFromSchema(root, schema.oneOf[0], depth + 1, visited);
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return buildSampleFromSchema(root, schema.anyOf[0], depth + 1, visited);
  }

  if (schema.type === 'array' || schema.items) {
    const item = buildSampleFromSchema(root, schema.items || {}, depth + 1, visited);
    return [item];
  }

  if (schema.type === 'object' || schema.properties) {
    const obj: Record<string, any> = {};
    const props = schema.properties || {};
    for (const [key, propSchema] of Object.entries<any>(props)) {
      obj[key] = buildSampleFromSchema(root, propSchema, depth + 1, visited);
    }
    return obj;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }

  switch (schema.type) {
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'string':
      if (schema.format === 'date-time') return new Date().toISOString();
      if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
      if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
      if (schema.format === 'email') return 'user@example.com';
      return 'string';
    default:
      return null;
  }
}

export function parseOpenApiSpec(
  rawJson: string,
  createId: () => string,
  sourceUrl?: string
): OpenApiParseResult {
  let spec: Record<string, any>;
  try {
    spec = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON in Swagger/OpenAPI spec.');
  }

  if (!spec || typeof spec !== 'object' || !spec.paths) {
    throw new Error('Not a valid OpenAPI / Swagger JSON (missing "paths").');
  }

  const projectName = String(spec.info?.title || 'Imported API').trim();

  // Resolve Base URL
  let baseUrl = '';
  if (Array.isArray(spec.servers) && spec.servers[0]?.url) {
    baseUrl = String(spec.servers[0].url).replace(/\/+$/, '');
  } else if (spec.host) {
    const scheme = Array.isArray(spec.schemes) && spec.schemes[0] ? spec.schemes[0] : 'https';
    const basePath = spec.basePath ? String(spec.basePath).replace(/\/+$/, '') : '';
    baseUrl = `${scheme}://${spec.host}${basePath}`;
  }
  if (!baseUrl && sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      baseUrl = u.origin;
    } catch {
      // ignore
    }
  }
  if (baseUrl.startsWith('/') && sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      baseUrl = `${u.origin}${baseUrl}`;
    } catch {
      // ignore
    }
  }

  const folderSet = new Set<string>();
  const requests: RequestDraft[] = [];

  for (const [rawPath, pathItem] of Object.entries<any>(spec.paths || {})) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const sharedParams: any[] = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const m of HTTP_METHODS) {
      const op = pathItem[m.toLowerCase()];
      if (!op || typeof op !== 'object') continue;

      const folder = Array.isArray(op.tags) && op.tags[0] ? String(op.tags[0]) : undefined;
      if (folder) folderSet.add(folder);

      const allParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      const queryParams: KeyValueRow[] = [];
      const headers: KeyValueRow[] = [];
      let swagger2BodySchema: any = null;

      for (const rawP of allParams) {
        const p = rawP?.$ref ? resolveRef(spec, rawP.$ref) : rawP;
        if (!p) continue;
        if (p.in === 'query') {
          queryParams.push({
            key: String(p.name || ''),
            value: p.example !== undefined ? String(p.example) : '',
            enabled: Boolean(p.required),
          });
        } else if (p.in === 'header') {
          headers.push({
            key: String(p.name || ''),
            value: p.example !== undefined ? String(p.example) : '',
            enabled: Boolean(p.required),
          });
        } else if (p.in === 'body' && p.schema) {
          swagger2BodySchema = p.schema;
        }
      }

      if (queryParams.length === 0) queryParams.push({ key: '', value: '', enabled: true });
      if (headers.length === 0) headers.push({ key: '', value: '', enabled: true });

      // Body (OpenAPI 3 requestBody or Swagger 2 body param)
      let body: BodyConfig = { type: 'none' };
      const reqBody = op.requestBody?.$ref
        ? resolveRef(spec, op.requestBody.$ref)
        : op.requestBody;

      if (reqBody?.content) {
        const jsonMedia =
          reqBody.content['application/json'] ||
          reqBody.content['application/*+json'] ||
          Object.entries<any>(reqBody.content).find(([k]) => k.includes('json'))?.[1];
        const formMedia = reqBody.content['application/x-www-form-urlencoded'];

        if (jsonMedia?.schema) {
          const sample = buildSampleFromSchema(spec, jsonMedia.schema);
          body = { type: 'json', content: JSON.stringify(sample, null, 2) };
        } else if (formMedia?.schema?.properties) {
          const fields: KeyValueRow[] = Object.keys(formMedia.schema.properties).map((k) => ({
            key: k,
            value: '',
            enabled: true,
          }));
          body = {
            type: 'urlencoded',
            fields: fields.length > 0 ? fields : [{ key: '', value: '', enabled: true }],
          };
        }
      } else if (swagger2BodySchema) {
        const sample = buildSampleFromSchema(spec, swagger2BodySchema);
        body = { type: 'json', content: JSON.stringify(sample, null, 2) };
      }

      // Convert {id} path param to {{id}}
      const normalizedPath = rawPath.replace(/\{([^}]+)\}/g, '{{$1}}');
      const fullUrl = baseUrl ? `{{base_url}}${normalizedPath}` : normalizedPath;

      requests.push({
        id: createId(),
        name: String(op.summary || op.operationId || rawPath),
        folder,
        method: m,
        url: fullUrl,
        params: queryParams,
        headers,
        auth: { type: 'none' },
        body,
        extracts: [{ envVar: '', jsonPath: '', enabled: true }],
        timeout_ms: 30_000,
        updatedAt: Date.now(),
      });
    }
  }

  return {
    projectName,
    baseUrl,
    folders: Array.from(folderSet),
    requests,
  };
}
