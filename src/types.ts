export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface KeyValueRow {
  key: string;
  value: string;
  enabled: boolean;
  isSecret?: boolean;
}

export type AuthConfig =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'basic'; username: string; password: string };

export interface MultipartFieldRow {
  id: string;
  key: string;
  value: string;
  fieldType: 'text' | 'file';
  fileName?: string;
  enabled: boolean;
}

export type BodyConfig =
  | { type: 'none' }
  | { type: 'json'; content: string }
  | { type: 'raw'; content: string; content_type: string }
  | { type: 'urlencoded'; fields: KeyValueRow[] }
  | { type: 'multipart'; fields: MultipartFieldRow[] };

export interface ExtractRule {
  envVar: string;
  jsonPath: string;
  enabled: boolean;
}

export interface RequestDependency {
  requestId: string;
  onlyIfMissing?: boolean;
}

export interface ScriptLogEntry {
  level: 'log' | 'warn' | 'error';
  message: string;
}

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface ScriptRunResult {
  skipped: boolean;
  logs: ScriptLogEntry[];
  tests: ScriptTestResult[];
  updatedVars: { key: string; value: string }[];
  error?: string;
}

export interface RequestDraft {
  id: string;
  name: string;
  folder?: string;
  method: HttpMethod;
  url: string;
  params: KeyValueRow[];
  headers: KeyValueRow[];
  auth: AuthConfig;
  body: BodyConfig;
  extracts?: ExtractRule[];
  preRequestScript?: string;
  postResponseScript?: string;
  dependsOn?: RequestDependency[];
  retryDepsOn401?: boolean;
  timeout_ms: number;
  lastStatus?: number;
  lastDurationMs?: number;
  updatedAt: number;
}

export interface HttpResponsePayload {
  status: number;
  status_text: string;
  duration_ms: number;
  size_bytes: number;
  headers: KeyValueRow[];
  body: string;
  is_json: boolean;
}

export interface EnvProfile {
  id: string;
  name: string;
  variables: KeyValueRow[];
}

export interface EnvironmentConfig {
  id: string;
  name: string;
  variables: KeyValueRow[];
  profiles?: EnvProfile[];
  activeProfileId?: string | null;
}

export interface RunFlow {
  id: string;
  name: string;
  requestIds: string[];
}

export interface Project {
  id: string;
  name: string;
  environments: EnvironmentConfig[];
  activeEnvId: string | null;
  folders?: string[];
  collapsedFolders?: string[];
  folderRunOrder?: Record<string, string[]>;
  flows?: RunFlow[];
  openTabs?: RequestDraft[];
  activeTabIndex?: number;
  useCookies?: boolean;
  ignoreSsl?: boolean;
  saved: RequestDraft[];
  history: RequestDraft[];
}

export interface WorkspaceData {
  activeProjectId: string;
  projects: Project[];
  history?: RequestDraft[];
  saved?: RequestDraft[];
}
