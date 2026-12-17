import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl+';

function isModKey(e: KeyboardEvent | MouseEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
import {
  generateSnippet,
  isCurlCommand,
  parseCurlToDraft,
  replaceMatchingEnvVars,
  type SnippetFormat,
} from './curl';
import { parseOpenApiSpec } from './openapi';
import { parsePostmanJson } from './postman';
import { runRequestScript, type ScriptEnvAdapter } from './scripts';
import type {
  AuthConfig,
  BodyConfig,
  EnvProfile,
  EnvironmentConfig,
  ExtractRule,
  HttpMethod,
  HttpResponsePayload,
  KeyValueRow,
  MultipartFieldRow,
  Project,
  RequestDependency,
  RequestDraft,
  RunFlow,
  ScriptLogEntry,
  ScriptTestResult,
  WorkspaceData,
} from './types';

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function createEmptyDraft(): RequestDraft {
  return {
    id: uid(),
    name: '',
    method: 'GET',
    url: '',
    params: [{ key: '', value: '', enabled: true }],
    headers: [{ key: '', value: '', enabled: true }],
    auth: { type: 'none' },
    body: { type: 'none' },
    extracts: [{ envVar: '', jsonPath: '', enabled: true }],
    timeout_ms: 30_000,
    updatedAt: Date.now(),
  };
}

function createDefaultProject(name = 'Default Project'): Project {
  const localEnv: EnvironmentConfig = {
    id: uid(),
    name: 'Local',
    variables: [{ key: 'base_url', value: 'http://localhost:3000', enabled: true }],
  };
  return {
    id: uid(),
    name,
    environments: [localEnv],
    activeEnvId: null,
    saved: [],
    history: [],
  };
}

interface ExtractedItem {
  envVar: string;
  jsonPath: string;
  value: string;
}

interface SentRequestDetail {
  method: HttpMethod;
  url: string;
  headers: KeyValueRow[];
  bodyType: string;
  bodyText: string;
}

interface OpenTab {
  tabId: string;
  draft: RequestDraft;
  response: HttpResponsePayload | null;
  error: string | null;
  extractedVars: ExtractedItem[];
  scriptLogs?: ScriptLogEntry[];
  scriptTests?: ScriptTestResult[];
  scriptSkipped?: boolean;
  sentRequest?: SentRequestDetail;
  depsSummary?: string;
  isSending: boolean;
}

interface ProjectTabStore {
  tabs: OpenTab[];
  activeTabId: string;
}

let workspace: WorkspaceData = {
  activeProjectId: '',
  projects: [],
};
const tabsByProject: Record<string, ProjectTabStore> = {};
let currentDraft: RequestDraft = createEmptyDraft();
let lastResponse: HttpResponsePayload | null = null;
let sidebarTab: 'saved' | 'flows' | 'history' = 'saved';
let activeReqTab: 'params' | 'headers' | 'body' | 'auth' | 'extract' | 'depends' | 'scripts' = 'params';
let activeResTab: 'body' | 'headers' | 'extracted' | 'scripts' | 'request' = 'body';
let activeScriptPhase: 'post' | 'pre' = 'post';
let resViewMode: 'pretty' | 'raw' = 'pretty';
let editingEnvId: string | null = null;
let editingProfileId: string | null = null;

// DOM helpers
const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const projectSelectEl = $<HTMLSelectElement>('project-select');
const btnAddProjectEl = $<HTMLButtonElement>('btn-add-project');
const btnRenameProjectEl = $<HTMLButtonElement>('btn-rename-project');
const btnDeleteProjectEl = $<HTMLButtonElement>('btn-delete-project');
const btnExportProjectEl = $<HTMLButtonElement>('btn-export-project');
const btnImportProjectEl = $<HTMLButtonElement>('btn-import-project');
const importProjectFileEl = $<HTMLInputElement>('import-project-file');
const envSelectEl = $<HTMLSelectElement>('env-select');
const profileSelectEl = $<HTMLSelectElement>('profile-select');
const btnManageEnvEl = $<HTMLButtonElement>('btn-manage-env');

const requestTabsBarEl = $<HTMLDivElement>('request-tabs-bar');
const reqMethodEl = $<HTMLSelectElement>('req-method');
const urlHighlightEl = $<HTMLPreElement>('url-highlight');
const reqUrlEl = $<HTMLInputElement>('req-url');
const reqTimeoutEl = $<HTMLInputElement>('req-timeout');
const btnSendEl = $<HTMLButtonElement>('btn-send');
const btnSaveEl = $<HTMLButtonElement>('btn-save');
const btnNewEl = $<HTMLButtonElement>('btn-new-request');
const sidebarListEl = $<HTMLDivElement>('sidebar-list');
const sidebarSearchEl = $<HTMLInputElement>('sidebar-search');
const btnAddFolderEl = $<HTMLButtonElement>('btn-add-folder');
const btnBulkReplaceEl = $<HTMLButtonElement>('btn-bulk-replace');
const btnDedupeRequestsEl = $<HTMLButtonElement>('btn-dedupe-requests');
const btnAddFlowEl = $<HTMLButtonElement>('btn-add-flow');
const btnClearSidebarEl = $<HTMLButtonElement>('btn-clear-sidebar');
const savedCountEl = $<HTMLSpanElement>('saved-count');
const flowsCountEl = $<HTMLSpanElement>('flows-count');
const historyCountEl = $<HTMLSpanElement>('history-count');

const paramsTableEl = $<HTMLDivElement>('params-table');
const headersTableEl = $<HTMLDivElement>('headers-table');
const urlencodedTableEl = $<HTMLDivElement>('urlencoded-table');
const extractTableEl = $<HTMLDivElement>('extract-table');
const paramsCountEl = $<HTMLSpanElement>('params-count');
const headersCountEl = $<HTMLSpanElement>('headers-count');
const extractCountEl = $<HTMLSpanElement>('extract-count');
const dependsCountEl = $<HTMLSpanElement>('depends-count');
const dependsAddSelectEl = $<HTMLSelectElement>('depends-add-select');
const btnAddDependEl = $<HTMLButtonElement>('btn-add-depend');
const dependsListEl = $<HTMLDivElement>('depends-list');
const dependsRetry401CbEl = $<HTMLInputElement>('depends-retry-401-cb');
const resDepsBadgeEl = $<HTMLSpanElement>('res-deps-badge');
const bodyIndicatorEl = $<HTMLSpanElement>('body-indicator');
const authIndicatorEl = $<HTMLSpanElement>('auth-indicator');

const bodyNoneMsgEl = $<HTMLDivElement>('body-none-msg');
const bodyEditorWrapEl = $<HTMLDivElement>('body-editor-wrap');
const bodyHighlightEl = $<HTMLPreElement>('body-highlight');
const bodyEditorEl = $<HTMLTextAreaElement>('body-editor');
const bodyUrlencodedWrapEl = $<HTMLDivElement>('body-urlencoded-wrap');
const bodyMultipartWrapEl = $<HTMLDivElement>('body-multipart-wrap');
const multipartTableEl = $<HTMLDivElement>('multipart-table');
const rawContentTypeEl = $<HTMLInputElement>('raw-content-type');
const btnFormatJsonEl = $<HTMLButtonElement>('btn-format-json');

const authTypeEl = $<HTMLSelectElement>('auth-type');
const authBearerFieldsEl = $<HTMLDivElement>('auth-bearer-fields');
const authBearerHighlightEl = $<HTMLPreElement>('auth-bearer-highlight');
const authBearerTokenEl = $<HTMLInputElement>('auth-bearer-token');
const authBasicFieldsEl = $<HTMLDivElement>('auth-basic-fields');
const authBasicUserHighlightEl = $<HTMLPreElement>('auth-basic-user-highlight');
const authBasicUserEl = $<HTMLInputElement>('auth-basic-user');
const authBasicPassEl = $<HTMLInputElement>('auth-basic-pass');

const resMetaEl = $<HTMLDivElement>('res-meta');
const resExtractedEl = $<HTMLSpanElement>('res-extracted');
const resStatusEl = $<HTMLSpanElement>('res-status');
const resTimeEl = $<HTMLSpanElement>('res-time');
const resSizeEl = $<HTMLSpanElement>('res-size');
const resHeadersCountEl = $<HTMLSpanElement>('res-headers-count');
const resExtractedCountEl = $<HTMLSpanElement>('res-extracted-count');
const resScriptsCountEl = $<HTMLSpanElement>('res-scripts-count');
const resEmptyEl = $<HTMLDivElement>('res-empty');
const resLoadingEl = $<HTMLDivElement>('res-loading');
const resErrorEl = $<HTMLDivElement>('res-error');
const resTabBodyEl = $<HTMLDivElement>('res-tab-body');
const resTabHeadersEl = $<HTMLDivElement>('res-tab-headers');
const resTabExtractedEl = $<HTMLDivElement>('res-tab-extracted');
const resTabScriptsEl = $<HTMLDivElement>('res-tab-scripts');
const resScriptsEmptyEl = $<HTMLDivElement>('res-scripts-empty');
const resTestsListEl = $<HTMLDivElement>('res-tests-list');
const resConsoleListEl = $<HTMLDivElement>('res-console-list');
const resTabRequestEl = $<HTMLDivElement>('res-tab-request');
const resReqEmptyEl = $<HTMLDivElement>('res-req-empty');
const resReqDetailEl = $<HTMLDivElement>('res-req-detail');
const resReqMethodEl = $<HTMLSpanElement>('res-req-method');
const resReqUrlEl = $<HTMLElement>('res-req-url');
const resReqHeadersTbodyEl = $<HTMLTableSectionElement>('res-req-headers-tbody');
const resReqBodyTypeEl = $<HTMLSpanElement>('res-req-body-type');
const resReqBodyOutputEl = $<HTMLPreElement>('res-req-body-output');
const btnCopySentUrlEl = $<HTMLButtonElement>('btn-copy-sent-url');
const btnCopySentBodyEl = $<HTMLButtonElement>('btn-copy-sent-body');
const scriptsIndicatorEl = $<HTMLSpanElement>('scripts-indicator');
const btnScriptPostEl = $<HTMLButtonElement>('btn-script-post');
const btnScriptPreEl = $<HTMLButtonElement>('btn-script-pre');
const postScriptDotEl = $<HTMLSpanElement>('post-script-dot');
const preScriptDotEl = $<HTMLSpanElement>('pre-script-dot');
const scriptHighlightEl = $<HTMLPreElement>('script-highlight');
const scriptEditorEl = $<HTMLTextAreaElement>('script-editor');
const resExtractedEmptyEl = $<HTMLDivElement>('res-extracted-empty');
const resExtractedTableEl = $<HTMLTableElement>('res-extracted-table');
const resExtractedTbodyEl = $<HTMLTableSectionElement>('res-extracted-tbody');
const resJsonTreeEl = $<HTMLDivElement>('res-json-tree');
const resDiffOutputEl = $<HTMLDivElement>('res-diff-output');
const resBodyOutputEl = $<HTMLPreElement>('res-body-output');
const resHeadersTbodyEl = $<HTMLTableSectionElement>('res-headers-tbody');
const btnViewPrettyEl = $<HTMLButtonElement>('btn-view-pretty');
const btnViewRawEl = $<HTMLButtonElement>('btn-view-raw');
const btnExpandAllEl = $<HTMLButtonElement>('btn-expand-all');
const btnCollapseAllEl = $<HTMLButtonElement>('btn-collapse-all');
const btnResFindEl = $<HTMLButtonElement>('btn-res-find');
const btnPinResEl = $<HTMLButtonElement>('btn-pin-res');
const btnDiffResEl = $<HTMLButtonElement>('btn-diff-res');
const btnSaveResEl = $<HTMLButtonElement>('btn-save-res');
const resSearchBarEl = $<HTMLDivElement>('res-search-bar');
const resSearchInputEl = $<HTMLInputElement>('res-search-input');
const resSearchCountEl = $<HTMLSpanElement>('res-search-count');
const btnCopyResEl = $<HTMLButtonElement>('btn-copy-res');

const qeModalEl = $<HTMLDivElement>('quick-extract-modal');
const qePathInputEl = $<HTMLInputElement>('qe-path-input');
const qeValuePreviewEl = $<HTMLDivElement>('qe-value-preview');
const qeVarInputEl = $<HTMLInputElement>('qe-var-input');
const qeAddRuleCbEl = $<HTMLInputElement>('qe-add-rule-cb');

// Modals
const promptModalEl = $<HTMLDivElement>('prompt-modal');
const promptModalTitleEl = $<HTMLHeadingElement>('prompt-modal-title');
const promptModalInputEl = $<HTMLInputElement>('prompt-modal-input');
const promptModalOkEl = $<HTMLButtonElement>('prompt-modal-ok');
const promptModalCancelEl = $<HTMLButtonElement>('prompt-modal-cancel');
const promptModalCloseEl = $<HTMLButtonElement>('prompt-modal-close');

const envModalEl = $<HTMLDivElement>('env-modal');
const envModalProjectNameEl = $<HTMLSpanElement>('env-modal-project-name');
const envModalListEl = $<HTMLDivElement>('env-modal-list');
const envEditorEmptyEl = $<HTMLDivElement>('env-editor-empty');
const envEditorBodyEl = $<HTMLDivElement>('env-editor-body');
const envNameInputEl = $<HTMLInputElement>('env-name-input');
const envVarsTableEl = $<HTMLDivElement>('env-vars-table');
const envTooltipEl = $<HTMLDivElement>('env-tooltip');
const envAcPopupEl = $<HTMLDivElement>('env-ac-popup');

const btnImportCurlEl = $<HTMLButtonElement>('btn-import-curl');
const curlModalEl = $<HTMLDivElement>('curl-modal');
const curlInputEl = $<HTMLTextAreaElement>('curl-input');
const curlFilterCbEl = $<HTMLInputElement>('curl-filter-cb');
const curlReplaceEnvCbEl = $<HTMLInputElement>('curl-replace-env-cb');
const curlErrorEl = $<HTMLDivElement>('curl-error');

const btnCodeSnippetEl = $<HTMLButtonElement>('btn-code-snippet');
const btnReqOptionsEl = $<HTMLButtonElement>('btn-req-options');
const optionsPopoverEl = $<HTMLDivElement>('options-popover');
const optionsBadgeDotEl = $<HTMLSpanElement>('options-badge-dot');
const btnCookiesEl = $<HTMLButtonElement>('btn-cookies');
const btnClearCookiesEl = $<HTMLButtonElement>('btn-clear-cookies');
const btnSslEl = $<HTMLButtonElement>('btn-ssl');
const uiTooltipEl = $<HTMLDivElement>('ui-tooltip');
const btnToggleLayoutEl = $<HTMLButtonElement>('btn-toggle-layout');
const splitPanesEl = $<HTMLElement>('split-panes');
const codeModalEl = $<HTMLDivElement>('code-modal');
const codeOutputEl = $<HTMLPreElement>('code-output');
const codeResolveCbEl = $<HTMLInputElement>('code-resolve-cb');
const codeMaskSecretsCbEl = $<HTMLInputElement>('code-mask-secrets-cb');
const codeCopyBtnEl = $<HTMLButtonElement>('code-modal-copy');

const btnImportSwaggerEl = $<HTMLButtonElement>('btn-import-swagger');
const swaggerModalEl = $<HTMLDivElement>('swagger-modal');
const swaggerUrlInputEl = $<HTMLInputElement>('swagger-url-input');
const swaggerFileInputEl = $<HTMLInputElement>('swagger-file-input');
const swaggerJsonInputEl = $<HTMLTextAreaElement>('swagger-json-input');
const swaggerNewProjectCbEl = $<HTMLInputElement>('swagger-new-project-cb');
const swaggerErrorEl = $<HTMLDivElement>('swagger-error');
const btnFetchSwaggerEl = $<HTMLButtonElement>('btn-fetch-swagger');

const btnImportPostmanEl = $<HTMLButtonElement>('btn-import-postman');
const postmanModalEl = $<HTMLDivElement>('postman-modal');
const postmanFileInputEl = $<HTMLInputElement>('postman-file-input');
const postmanJsonInputEl = $<HTMLTextAreaElement>('postman-json-input');
const postmanNewProjectCbEl = $<HTMLInputElement>('postman-new-project-cb');
const postmanErrorEl = $<HTMLDivElement>('postman-error');

const cmdModalEl = $<HTMLDivElement>('cmd-modal');
const cmdInputEl = $<HTMLInputElement>('cmd-input');
const cmdListEl = $<HTMLDivElement>('cmd-list');
const sbContextMenuEl = $<HTMLDivElement>('sb-context-menu');

const exportProjModalEl = $<HTMLDivElement>('export-proj-modal');
const exportProjNameEl = $<HTMLElement>('export-proj-name');
const exportIncludeEnvCbEl = $<HTMLInputElement>('export-include-env-cb');
const exportIncludeSecretsCbEl = $<HTMLInputElement>('export-include-secrets-cb');

const unsavedModalEl = $<HTMLDivElement>('unsaved-modal');
const unsavedListEl = $<HTMLUListElement>('unsaved-list');

function getProjectTabStore(projId = getActiveProject().id): ProjectTabStore {
  let store = tabsByProject[projId];
  if (!store || store.tabs.length === 0) {
    const firstTab: OpenTab = {
      tabId: uid(),
      draft: createEmptyDraft(),
      response: null,
      error: null,
      extractedVars: [],
      isSending: false,
    };
    store = { tabs: [firstTab], activeTabId: firstTab.tabId };
    tabsByProject[projId] = store;
  }
  return store;
}

function getActiveTab(): OpenTab {
  const store = getProjectTabStore();
  let tab = store.tabs.find((t) => t.tabId === store.activeTabId);
  if (!tab) {
    tab = store.tabs[0];
    store.activeTabId = tab.tabId;
  }
  return tab;
}

function syncCurrentDraftToTab(): void {
  const tab = getActiveTab();
  tab.draft = collectCurrentDraft();
}

function normalizeDraftForCompare(d: RequestDraft) {
  return {
    name: d.name,
    folder: d.folder || '',
    method: d.method,
    url: d.url,
    params: (d.params || []).filter((r) => r.key.trim() || r.value.trim()),
    headers: (d.headers || []).filter((r) => r.key.trim() || r.value.trim()),
    auth: d.auth,
    body: d.body,
    extracts: (d.extracts || []).filter((r) => r.envVar.trim() || r.jsonPath.trim()),
    preRequestScript: (d.preRequestScript || '').trim(),
    postResponseScript: (d.postResponseScript || '').trim(),
    dependsOn: d.dependsOn || [],
    retryDepsOn401: Boolean(d.retryDepsOn401),
    timeout_ms: d.timeout_ms || 30_000,
  };
}

function draftContentSignature(d: RequestDraft): string {
  return JSON.stringify(normalizeDraftForCompare(d));
}

function buildDraftDiffDetails(
  draft: RequestDraft,
  proj: Project
): Array<{ field: string; before: string; after: string }> {
  const saved = proj.saved.find((s) => s.id === draft.id);
  const a = normalizeDraftForCompare(draft);
  if (!saved) {
    return [
      {
        field: 'New Request',
        before: '(not saved yet)',
        after: `${a.method} ${a.url || '(empty URL)'}`,
      },
    ];
  }
  const b = normalizeDraftForCompare(saved);
  const diffs: Array<{ field: string; before: string; after: string }> = [];
  const pushIfChanged = (field: string, beforeVal: unknown, afterVal: unknown) => {
    const bStr = typeof beforeVal === 'string' ? beforeVal : JSON.stringify(beforeVal, null, 2);
    const aStr = typeof afterVal === 'string' ? afterVal : JSON.stringify(afterVal, null, 2);
    if (bStr !== aStr) {
      diffs.push({ field, before: bStr || '(empty)', after: aStr || '(empty)' });
    }
  };
  pushIfChanged('Name', b.name, a.name);
  pushIfChanged('Folder', b.folder, a.folder);
  pushIfChanged('Method', b.method, a.method);
  pushIfChanged('URL', b.url, a.url);
  pushIfChanged('Params', b.params, a.params);
  pushIfChanged('Headers', b.headers, a.headers);
  pushIfChanged('Auth', b.auth, a.auth);
  pushIfChanged('Body', b.body, a.body);
  pushIfChanged('Extract', b.extracts, a.extracts);
  pushIfChanged('Pre-request Script', b.preRequestScript, a.preRequestScript);
  pushIfChanged('Post-response Script', b.postResponseScript, a.postResponseScript);
  pushIfChanged(
    'Depends',
    { dependsOn: b.dependsOn, retryDepsOn401: b.retryDepsOn401 },
    { dependsOn: a.dependsOn, retryDepsOn401: a.retryDepsOn401 }
  );
  pushIfChanged('Timeout (ms)', String(b.timeout_ms), String(a.timeout_ms));
  return diffs;
}

function getDraftChangedFields(draft: RequestDraft, proj: Project): string[] {
  const saved = proj.saved.find((s) => s.id === draft.id);
  if (!saved) return ['New'];
  return buildDraftDiffDetails(draft, proj).map((d) => d.field);
}

function isDraftDirty(draft: RequestDraft, proj: Project): boolean {
  const saved = proj.saved.find((s) => s.id === draft.id);
  if (saved) {
    return draftContentSignature(draft) !== draftContentSignature(saved);
  }
  return Boolean(
    draft.url.trim() ||
      (draft.body.type === 'json' && draft.body.content.trim()) ||
      (draft.body.type === 'raw' && draft.body.content.trim())
  );
}

let tabsPersistTimer: number | null = null;
function scheduleWorkspacePersist(): void {
  if (tabsPersistTimer !== null) {
    window.clearTimeout(tabsPersistTimer);
  }
  tabsPersistTimer = window.setTimeout(() => {
    tabsPersistTimer = null;
    void persistWorkspace();
  }, 600);
}

function renderRequestTabs(): void {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  requestTabsBarEl.innerHTML = '';

  store.tabs.forEach((tab) => {
    const isActive = tab.tabId === store.activeTabId;
    const draft = isActive ? currentDraft : tab.draft;

    const tabEl = document.createElement('div');
    tabEl.className = `req-tab${isActive ? ' active' : ''}`;
    tabEl.title = draft.name || draft.url || 'New Request';

    const methodSpan = document.createElement('span');
    methodSpan.className = `req-tab-method method-${draft.method}`;
    methodSpan.textContent = draft.method;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'req-tab-title';
    titleSpan.textContent = draft.name || draft.url || 'New Request';

    tabEl.append(methodSpan, titleSpan);

    if (isDraftDirty(draft, proj)) {
      const changedFields = getDraftChangedFields(draft, proj);
      const changedText =
        changedFields.length > 0 ? `Unsaved changes: ${changedFields.join(', ')}` : 'Unsaved changes';
      tabEl.title = `${tabEl.title} (${changedText})`;
      const dirtyDot = document.createElement('span');
      dirtyDot.className = 'req-tab-dirty';
      dirtyDot.textContent = '•';
      dirtyDot.style.cursor = 'pointer';
      dirtyDot.title = `${changedText} — click to view diff`;
      dirtyDot.addEventListener('click', (e) => {
        e.stopPropagation();
        openUnsavedDiffModal(tab.tabId);
      });
      tabEl.appendChild(dirtyDot);
    }

    const closeBtn = document.createElement('button');
    closeBtn.className = 'req-tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = `Close Tab (${MOD_LABEL}W)`;
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(tab.tabId);
    });

    tabEl.addEventListener('click', () => {
      if (!isActive) {
        switchToTab(tab.tabId);
      }
    });

    tabEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTabContextMenu(tab.tabId, e.clientX, e.clientY);
    });

    tabEl.addEventListener('dblclick', async (e) => {
      e.stopPropagation();
      const targetDraft = isActive ? currentDraft : tab.draft;
      const nextName = await openPromptModal(
        'Rename Request',
        targetDraft.name || targetDraft.url || '',
        'Request name...'
      );
      if (!nextName) return;
      targetDraft.name = nextName;
      tab.draft.name = nextName;
      const savedItem = proj.saved.find((s) => s.id === targetDraft.id);
      if (savedItem) {
        savedItem.name = nextName;
      }
      renderRequestTabs();
      renderSidebar();
      await persistWorkspace();
    });

    tabEl.appendChild(closeBtn);
    requestTabsBarEl.appendChild(tabEl);
  });

  const addBtn = document.createElement('button');
  addBtn.className = 'req-tab-add';
  addBtn.textContent = '+';
  addBtn.title = `New Request Tab (${MOD_LABEL}N)`;
  addBtn.addEventListener('click', () => createNewTab());
  requestTabsBarEl.appendChild(addBtn);
}

function switchToTab(tabId: string): void {
  syncCurrentDraftToTab();
  const store = getProjectTabStore();
  const target = store.tabs.find((t) => t.tabId === tabId);
  if (!target) return;
  store.activeTabId = target.tabId;
  lastResponse = target.response;
  loadDraftIntoUi(target.draft);
  renderResponse();
  renderRequestTabs();
}

function createNewTab(initialDraft?: RequestDraft): void {
  const store = getProjectTabStore();
  if (store.tabs.length > 0) {
    syncCurrentDraftToTab();
  }
  const newTab: OpenTab = {
    tabId: uid(),
    draft: initialDraft ? structuredClone(initialDraft) : createEmptyDraft(),
    response: null,
    error: null,
    extractedVars: [],
    isSending: false,
  };
  store.tabs.push(newTab);
  store.activeTabId = newTab.tabId;
  lastResponse = null;
  loadDraftIntoUi(newTab.draft);
  renderResponse();
  renderRequestTabs();
  if (!initialDraft) {
    reqUrlEl.focus();
  }
}

function forceCloseTab(tabId: string): void {
  const store = getProjectTabStore();
  const idx = store.tabs.findIndex((t) => t.tabId === tabId);
  if (idx === -1) return;

  if (store.tabs.length === 1) {
    const fresh = createEmptyDraft();
    store.tabs[0] = {
      tabId: uid(),
      draft: fresh,
      response: null,
      error: null,
      extractedVars: [],
      isSending: false,
    };
    store.activeTabId = store.tabs[0].tabId;
    lastResponse = null;
    loadDraftIntoUi(fresh);
    renderResponse();
    renderRequestTabs();
    void persistWorkspace();
    return;
  }

  const closingActive = store.activeTabId === tabId;
  store.tabs.splice(idx, 1);
  if (closingActive) {
    const nextTab = store.tabs[Math.min(idx, store.tabs.length - 1)];
    store.activeTabId = nextTab.tabId;
    lastResponse = nextTab.response;
    loadDraftIntoUi(nextTab.draft);
    renderResponse();
  }
  renderRequestTabs();
  void persistWorkspace();
}

function closeTab(tabId: string): void {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const tab = store.tabs.find((t) => t.tabId === tabId);
  if (!tab) return;

  const isActive = store.activeTabId === tabId;
  const draftToCheck = isActive ? collectCurrentDraft() : tab.draft;
  if (isActive) {
    tab.draft = draftToCheck;
  }

  if (isDraftDirty(draftToCheck, proj)) {
    openUnsavedModal([{ proj, tab, draft: draftToCheck }], 'tab', tabId);
    return;
  }

  forceCloseTab(tabId);
}

function closeTabsBatch(tabIds: string[]): void {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const idSet = new Set(tabIds);
  const dirtyEntries: DirtyTabInfo[] = [];
  const cleanIds: string[] = [];

  store.tabs.forEach((tab) => {
    if (!idSet.has(tab.tabId)) return;
    const isActive = store.activeTabId === tab.tabId;
    const draftToCheck = isActive ? collectCurrentDraft() : tab.draft;
    if (isActive) tab.draft = draftToCheck;

    if (isDraftDirty(draftToCheck, proj)) {
      dirtyEntries.push({ proj, tab, draft: draftToCheck });
    } else {
      cleanIds.push(tab.tabId);
    }
  });

  cleanIds.forEach((id) => forceCloseTab(id));

  if (dirtyEntries.length === 1) {
    openUnsavedModal(dirtyEntries, 'tab', dirtyEntries[0].tab.tabId);
  } else if (dirtyEntries.length > 1) {
    unsavedClosingTabIds = dirtyEntries.map((d) => d.tab.tabId);
    openUnsavedModal(dirtyEntries, 'tabs');
  }
}

function openTabContextMenu(tabId: string, clientX: number, clientY: number): void {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const targetTab = store.tabs.find((t) => t.tabId === tabId);
  const targetDraft = targetTab
    ? store.activeTabId === tabId
      ? collectCurrentDraft()
      : targetTab.draft
    : null;
  sbContextMenuEl.innerHTML = '';

  const addAction = (label: string, onClick: () => void, danger = false) => {
    const btn = document.createElement('div');
    btn.className = `ctx-item${danger ? ' danger' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      hideSidebarContextMenu();
      onClick();
    });
    sbContextMenuEl.appendChild(btn);
  };

  if (targetDraft && isDraftDirty(targetDraft, proj)) {
    addAction('View Unsaved Diff', () => openUnsavedDiffModal(tabId));
    const sep = document.createElement('div');
    sep.className = 'ctx-sep';
    sbContextMenuEl.appendChild(sep);
  }

  addAction('Close Tab', () => closeTab(tabId));
  if (store.tabs.length > 1) {
    addAction('Close Other Tabs', () => {
      closeTabsBatch(store.tabs.filter((t) => t.tabId !== tabId).map((t) => t.tabId));
    });
  }
  addAction(
    'Close All Tabs',
    () => {
      closeTabsBatch(store.tabs.map((t) => t.tabId));
    },
    true
  );

  sbContextMenuEl.style.display = 'block';
  const rect = sbContextMenuEl.getBoundingClientRect();
  const left = Math.min(clientX, window.innerWidth - rect.width - 8);
  const top = Math.min(clientY, window.innerHeight - rect.height - 8);
  sbContextMenuEl.style.left = `${Math.max(6, left)}px`;
  sbContextMenuEl.style.top = `${Math.max(6, top)}px`;
}

function openDraftInTab(draft: RequestDraft): void {
  const store = getProjectTabStore();
  const existing = store.tabs.find((t) => t.draft.id === draft.id);
  if (existing) {
    switchToTab(existing.tabId);
    return;
  }

  const active = getActiveTab();
  const isBlank =
    !currentDraft.url.trim() &&
    !currentDraft.name.trim() &&
    !active.response &&
    !active.error;
  if (isBlank) {
    active.draft = structuredClone(draft);
    active.response = null;
    active.error = null;
    active.extractedVars = [];
    lastResponse = null;
    loadDraftIntoUi(active.draft);
    renderResponse();
    renderRequestTabs();
  } else {
    createNewTab(draft);
  }
}

function getActiveProject(): Project {
  let proj = workspace.projects.find((p) => p.id === workspace.activeProjectId);
  if (!proj) {
    if (workspace.projects.length === 0) {
      proj = createDefaultProject();
      workspace.projects.push(proj);
    } else {
      proj = workspace.projects[0];
    }
    workspace.activeProjectId = proj.id;
  }
  return proj;
}

function getActiveEnvMap(): Record<string, string> {
  const proj = getActiveProject();
  if (!proj.activeEnvId) return {};
  const env = proj.environments.find((e) => e.id === proj.activeEnvId);
  if (!env) return {};
  const map: Record<string, string> = {};
  for (const row of env.variables) {
    if (row.enabled && row.key.trim()) {
      map[row.key.trim()] = row.value;
    }
  }
  if (env.activeProfileId && env.profiles) {
    const profile = env.profiles.find((p) => p.id === env.activeProfileId);
    if (profile) {
      for (const row of profile.variables) {
        if (row.enabled && row.key.trim()) {
          map[row.key.trim()] = row.value;
        }
      }
    }
  }
  return map;
}

const DYNAMIC_VAR_DESCRIPTIONS: Record<string, string> = {
  $uuid: 'Dynamic: Random UUID v4',
  $timestamp: 'Dynamic: Unix timestamp (seconds)',
  $isoTimestamp: 'Dynamic: ISO 8601 UTC timestamp',
  $randomInt: 'Dynamic: Random integer (0–99999)',
  $randomEmail: 'Dynamic: Random email address',
};

function resolveDynamicVar(key: string): string | null {
  switch (key) {
    case '$uuid':
      return crypto.randomUUID();
    case '$timestamp':
      return String(Math.floor(Date.now() / 1000));
    case '$isoTimestamp':
      return new Date().toISOString();
    case '$randomInt':
      return String(Math.floor(Math.random() * 100000));
    case '$randomEmail':
      return `user_${Math.random().toString(36).slice(2, 8)}@example.com`;
    default:
      return null;
  }
}

function resolveTemplate(text: string, envMap: Record<string, string>): string {
  if (!text) return text;
  return text.replace(/\{\{\s*([$a-zA-Z0-9_.-]+)\s*\}\}/g, (full, key: string) => {
    const dyn = resolveDynamicVar(key);
    if (dyn !== null) return dyn;
    return Object.prototype.hasOwnProperty.call(envMap, key) ? envMap[key] : full;
  });
}

function resolveKvRows(rows: KeyValueRow[], envMap: Record<string, string>): KeyValueRow[] {
  return rows.map((r) => ({
    key: resolveTemplate(r.key, envMap),
    value: resolveTemplate(r.value, envMap),
    enabled: r.enabled,
  }));
}

function openPromptModal(title: string, initialValue: string, placeholder = ''): Promise<string | null> {
  return new Promise((resolve) => {
    promptModalTitleEl.textContent = title;
    promptModalInputEl.value = initialValue;
    promptModalInputEl.placeholder = placeholder;
    promptModalEl.style.display = 'flex';
    promptModalInputEl.focus();
    promptModalInputEl.select();

    const cleanup = (result: string | null) => {
      promptModalEl.style.display = 'none';
      promptModalOkEl.removeEventListener('click', onOk);
      promptModalCancelEl.removeEventListener('click', onCancel);
      promptModalCloseEl.removeEventListener('click', onCancel);
      promptModalInputEl.removeEventListener('keydown', onKey);
      resolve(result);
    };

    const onOk = () => {
      const val = promptModalInputEl.value.trim();
      cleanup(val || null);
    };
    const onCancel = () => cleanup(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onOk();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };

    promptModalOkEl.addEventListener('click', onOk);
    promptModalCancelEl.addEventListener('click', onCancel);
    promptModalCloseEl.addEventListener('click', onCancel);
    promptModalInputEl.addEventListener('keydown', onKey);
  });
}

function openConfirmModal(
  title: string,
  message: string,
  okLabel = 'Delete',
  okStyle: 'danger' | 'primary' = 'danger'
): Promise<boolean> {
  const modalEl = $<HTMLDivElement>('confirm-modal');
  const titleEl = $<HTMLElement>('confirm-modal-title');
  const msgEl = $<HTMLElement>('confirm-modal-message');
  const okBtn = $<HTMLButtonElement>('confirm-modal-ok');
  const cancelBtn = $<HTMLButtonElement>('confirm-modal-cancel');
  const closeBtn = $<HTMLButtonElement>('confirm-modal-close');

  return new Promise((resolve) => {
    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okLabel;
    okBtn.className = okStyle === 'primary' ? 'btn-primary btn-sm' : 'btn-danger btn-sm';
    modalEl.style.display = 'flex';
    okBtn.focus();

    const cleanup = (result: boolean) => {
      modalEl.style.display = 'none';
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      closeBtn.removeEventListener('click', onCancel);
      modalEl.removeEventListener('click', onBackdrop);
      window.removeEventListener('keydown', onKey, true);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e: MouseEvent) => {
      if (e.target === modalEl) onCancel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        onOk();
      }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    closeBtn.addEventListener('click', onCancel);
    modalEl.addEventListener('click', onBackdrop);
    window.addEventListener('keydown', onKey, true);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightEnvVarsInHtml(escapedHtml: string): string {
  const envMap = getActiveEnvMap();
  return escapedHtml.replace(/\{\{\s*([$a-zA-Z0-9_.-]+)\s*\}\}/g, (full, key: string) => {
    if (Object.prototype.hasOwnProperty.call(DYNAMIC_VAR_DESCRIPTIONS, key)) {
      return `<span class="env-var-dyn" data-env-var="${escapeHtml(key)}">${full}</span>`;
    }
    const exists = Object.prototype.hasOwnProperty.call(envMap, key);
    const cls = exists ? 'env-var-ok' : 'env-var-missing';
    return `<span class="${cls}" data-env-var="${escapeHtml(key)}">${full}</span>`;
  });
}

function isEnvVarSecret(varName: string): boolean {
  const proj = getActiveProject();
  if (!proj.activeEnvId) return false;
  const env = proj.environments.find((e) => e.id === proj.activeEnvId);
  if (!env) return false;
  return env.variables.some(
    (v) => v.enabled && v.key.trim() === varName && Boolean(v.isSecret)
  );
}

function showEnvTooltip(varName: string, clientX: number, clientY: number): void {
  const dynDesc = DYNAMIC_VAR_DESCRIPTIONS[varName];
  const envMap = getActiveEnvMap();
  const exists = Boolean(dynDesc) || Object.prototype.hasOwnProperty.call(envMap, varName);
  const isSecret = !dynDesc && exists && isEnvVarSecret(varName);

  envTooltipEl.innerHTML = '';
  const keyEl = document.createElement('div');
  keyEl.className = exists ? 'env-tooltip-key' : 'env-tooltip-key missing';
  if (dynDesc) keyEl.style.color = '#c4b5fd';
  keyEl.textContent = `{{${varName}}}`;

  const valEl = document.createElement('div');
  valEl.className = 'env-tooltip-val';
  valEl.textContent = dynDesc
    ? dynDesc
    : isSecret
    ? '•••••••• (secret)'
    : exists
    ? envMap[varName] || '(empty string)'
    : 'Undefined in active environment';

  const hintEl = document.createElement('div');
  hintEl.className = 'env-tooltip-hint';
  hintEl.textContent = dynDesc ? 'Generated automatically on Send' : 'Ctrl + Click to edit in Environment';

  envTooltipEl.append(keyEl, valEl, hintEl);
  envTooltipEl.style.display = 'block';

  const pad = 12;
  const rect = envTooltipEl.getBoundingClientRect();
  const left = Math.min(clientX + pad, window.innerWidth - rect.width - 10);
  const top =
    clientY + rect.height + 16 > window.innerHeight
      ? clientY - rect.height - 10
      : clientY + 16;
  envTooltipEl.style.left = `${Math.max(8, left)}px`;
  envTooltipEl.style.top = `${Math.max(8, top)}px`;
}

function hideEnvTooltip(): void {
  envTooltipEl.style.display = 'none';
}

function getEnvVarSpanAtPoint(overlayInput: HTMLElement, x: number, y: number): HTMLElement | null {
  const prev = overlayInput.style.pointerEvents;
  overlayInput.style.pointerEvents = 'none';
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  overlayInput.style.pointerEvents = prev;
  if (!el) return null;
  return el.closest('[data-env-var]') as HTMLElement | null;
}

interface AutocompleteState {
  target: HTMLInputElement | HTMLTextAreaElement;
  startIdx: number;
  replaceEnd: number;
  items: { key: string; value: string }[];
  selectedIdx: number;
  plainVarName?: boolean;
}

let acState: AutocompleteState | null = null;

function hideAutocomplete(): void {
  acState = null;
  envAcPopupEl.style.display = 'none';
}

function getCaretCoordinates(
  el: HTMLInputElement | HTMLTextAreaElement,
  caretPos: number
): { left: number; top: number } {
  const rect = el.getBoundingClientRect();
  if (el instanceof HTMLInputElement) {
    return {
      left: Math.min(rect.left + 8, window.innerWidth - 260),
      top: rect.bottom + 4,
    };
  }

  const cs = window.getComputedStyle(el);
  const mirror = document.createElement('div');
  mirror.style.position = 'fixed';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordBreak = 'break-word';
  mirror.style.width = `${el.clientWidth}px`;
  mirror.style.fontFamily = cs.fontFamily;
  mirror.style.fontSize = cs.fontSize;
  mirror.style.lineHeight = cs.lineHeight;
  mirror.style.padding = cs.padding;
  mirror.style.border = cs.border;
  mirror.style.boxSizing = cs.boxSizing;

  mirror.textContent = el.value.slice(0, caretPos);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);

  const markerRect = marker.getBoundingClientRect();
  const mirrorRect = mirror.getBoundingClientRect();
  document.body.removeChild(mirror);

  const relX = markerRect.left - mirrorRect.left - el.scrollLeft;
  const relY = markerRect.top - mirrorRect.top - el.scrollTop;
  const lineH = parseFloat(cs.lineHeight) || 19;

  return {
    left: rect.left + Math.max(8, relX),
    top: rect.top + Math.max(0, relY) + lineH + 4,
  };
}

function applyAutocomplete(index: number): void {
  if (!acState) return;
  const item = acState.items[index];
  if (!item) return;

  const { target, startIdx, replaceEnd, plainVarName } = acState;
  const inserted = plainVarName ? item.key : `{{${item.key}}}`;
  const before = target.value.slice(0, startIdx);
  const after = target.value.slice(replaceEnd);
  target.value = `${before}${inserted}${after}`;

  const nextPos = before.length + inserted.length;
  target.focus();
  target.setSelectionRange(nextPos, nextPos);
  hideAutocomplete();

  target.dispatchEvent(new Event('input', { bubbles: true }));
}

function renderAutocomplete(): void {
  if (!acState || acState.items.length === 0) {
    hideAutocomplete();
    return;
  }

  envAcPopupEl.innerHTML = '';
  acState.items.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = `env-ac-item${idx === acState!.selectedIdx ? ' active' : ''}`;

    const k = document.createElement('span');
    k.className = 'env-ac-key';
    k.textContent = item.key;

    const v = document.createElement('span');
    v.className = 'env-ac-val';
    v.textContent = item.value || '(empty)';

    row.append(k, v);
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      applyAutocomplete(idx);
    });
    envAcPopupEl.appendChild(row);
  });

  const pos = getCaretCoordinates(acState.target, acState.startIdx);
  envAcPopupEl.style.display = 'block';
  const popupRect = envAcPopupEl.getBoundingClientRect();
  const left = Math.min(pos.left, window.innerWidth - popupRect.width - 10);
  const top =
    pos.top + popupRect.height > window.innerHeight - 10
      ? Math.max(8, pos.top - popupRect.height - 28)
      : pos.top;

  envAcPopupEl.style.left = `${Math.max(8, left)}px`;
  envAcPopupEl.style.top = `${top}px`;

  const activeEl = envAcPopupEl.querySelector('.env-ac-item.active');
  activeEl?.scrollIntoView({ block: 'nearest' });
}

function updateAutocomplete(target: HTMLInputElement | HTMLTextAreaElement): void {
  const caret = target.selectionStart;
  if (caret === null) {
    hideAutocomplete();
    return;
  }

  const textBefore = target.value.slice(0, caret);
  const match = textBefore.match(/\{\{([$a-zA-Z0-9_.-]*)$/);
  if (!match) {
    hideAutocomplete();
    return;
  }

  const envMap = getActiveEnvMap();
  const prefix = match[1].toLowerCase();
  const envItems = Object.entries(envMap)
    .filter(([key]) => key.toLowerCase().includes(prefix))
    .map(([key, value]) => ({ key, value }));
  const dynItems = Object.entries(DYNAMIC_VAR_DESCRIPTIONS)
    .filter(([key]) => key.toLowerCase().includes(prefix))
    .map(([key, value]) => ({ key, value }));
  const items = [...envItems, ...dynItems];

  if (items.length === 0) {
    hideAutocomplete();
    return;
  }

  const startIdx = caret - match[0].length;
  const textAfter = target.value.slice(caret);
  const replaceEnd = textAfter.startsWith('}}') ? caret + 2 : caret;

  acState = {
    target,
    startIdx,
    replaceEnd,
    items,
    selectedIdx: 0,
  };
  renderAutocomplete();
}

function updatePlainVarAutocomplete(target: HTMLInputElement): void {
  const envMap = getActiveEnvMap();
  const query = target.value.trim().toLowerCase();
  const items = Object.entries(envMap)
    .filter(([key]) => !query || key.toLowerCase().includes(query))
    .map(([key, value]) => ({ key, value }));

  if (items.length === 0) {
    hideAutocomplete();
    return;
  }

  acState = {
    target,
    startIdx: 0,
    replaceEnd: target.value.length,
    items,
    selectedIdx: 0,
    plainVarName: true,
  };
  renderAutocomplete();
}

function attachPlainEnvAutocomplete(inputEl: HTMLInputElement): void {
  inputEl.addEventListener('focus', () => updatePlainVarAutocomplete(inputEl));
  inputEl.addEventListener('input', () => updatePlainVarAutocomplete(inputEl));
  inputEl.addEventListener('blur', () => {
    setTimeout(() => {
      if (acState?.target === inputEl) {
        hideAutocomplete();
      }
    }, 120);
  });
  inputEl.addEventListener(
    'keydown',
    (e) => {
      if (!acState || acState.target !== inputEl) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        acState.selectedIdx = (acState.selectedIdx + 1) % acState.items.length;
        renderAutocomplete();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        acState.selectedIdx =
          (acState.selectedIdx - 1 + acState.items.length) % acState.items.length;
        renderAutocomplete();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        applyAutocomplete(acState.selectedIdx);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideAutocomplete();
      }
    },
    true
  );
}

function attachEnvVarInteraction(inputEl: HTMLInputElement | HTMLTextAreaElement): void {
  const el = inputEl as HTMLElement;
  el.addEventListener('mousemove', (e) => {
    const span = getEnvVarSpanAtPoint(el, e.clientX, e.clientY);
    const varName = span?.getAttribute('data-env-var');
    if (varName) {
      showEnvTooltip(varName, e.clientX, e.clientY);
      el.style.cursor = isModKey(e) ? 'pointer' : 'text';
    } else {
      hideEnvTooltip();
      el.style.cursor = 'text';
    }
  });

  el.addEventListener('mouseleave', () => {
    hideEnvTooltip();
    el.style.cursor = 'text';
  });

  el.addEventListener('mousedown', (e) => {
    if (!isModKey(e)) return;
    const span = getEnvVarSpanAtPoint(el, e.clientX, e.clientY);
    const varName = span?.getAttribute('data-env-var');
    if (varName) {
      e.preventDefault();
      hideEnvTooltip();
      hideAutocomplete();
      openEnvModal(varName);
    }
  });

  el.addEventListener('input', () => {
    updateAutocomplete(inputEl);
  });

  el.addEventListener('blur', () => {
    setTimeout(() => {
      if (acState?.target === inputEl) {
        hideAutocomplete();
      }
    }, 120);
  });

  el.addEventListener(
    'keydown',
    (e) => {
      if (!acState || acState.target !== inputEl) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        acState.selectedIdx = (acState.selectedIdx + 1) % acState.items.length;
        renderAutocomplete();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        acState.selectedIdx =
          (acState.selectedIdx - 1 + acState.items.length) % acState.items.length;
        renderAutocomplete();
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        applyAutocomplete(acState.selectedIdx);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideAutocomplete();
      }
    },
    true
  );
}

function highlightJson(jsonText: string): string {
  const escaped = escapeHtml(jsonText);
  const jsonColored = escaped.replace(
    /(&quot;(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\&])*&quot;(\s*:)?|\/\/[^\n]*|\/\*[\s\S]*?\*\/|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      if (match.startsWith('&quot;')) {
        if (match.endsWith(':')) {
          return `<span class="json-key">${match}</span>`;
        }
        return `<span class="json-str">${match}</span>`;
      }
      if (match.startsWith('//') || match.startsWith('/*')) {
        return `<span class="json-comment">${match}</span>`;
      }
      if (match === 'true' || match === 'false') {
        return `<span class="json-bool">${match}</span>`;
      }
      if (match === 'null') {
        return `<span class="json-null">${match}</span>`;
      }
      return `<span class="json-num">${match}</span>`;
    }
  );
  return highlightEnvVarsInHtml(jsonColored);
}

function highlightJs(code: string): string {
  const escaped = escapeHtml(code);
  return escaped.replace(
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|&quot;(?:\\.|[^\\&])*&quot;|&#39;(?:\\.|[^\\&])*&#39;|`(?:\\.|[^\\`])*`|\b(?:const|let|var|if|else|for|while|return|function|try|catch|throw|new|typeof|true|false|null|undefined|async|await)\b|\b(?:pm|env|res|skip|test|expect|console|JSON|Math|Number|String|Array|Object|Error)\b|-?\b\d+(?:\.\d+)?\b)/g,
    (match) => {
      if (match.startsWith('//') || match.startsWith('/*')) {
        return `<span class="json-comment">${match}</span>`;
      }
      if (match.startsWith('&quot;') || match.startsWith('&#39;') || match.startsWith('`')) {
        return `<span class="json-str">${match}</span>`;
      }
      if (/^(true|false)$/.test(match)) {
        return `<span class="json-bool">${match}</span>`;
      }
      if (/^(null|undefined)$/.test(match)) {
        return `<span class="json-null">${match}</span>`;
      }
      if (/^-?\d/.test(match)) {
        return `<span class="json-num">${match}</span>`;
      }
      if (/^(pm|env|res|skip|test|expect|console|JSON|Math|Number|String|Array|Object|Error)$/.test(match)) {
        return `<span class="js-builtin">${match}</span>`;
      }
      return `<span class="js-kw">${match}</span>`;
    }
  );
}

const KEYCHAIN_PLACEHOLDER = '__KEYCHAIN__';
const USE_KEYCHAIN_KEY = 'litepost_use_keychain';

function isKeychainEnabled(): boolean {
  return localStorage.getItem(USE_KEYCHAIN_KEY) !== 'false';
}

function makeKeychainAccount(
  projectId: string,
  envId: string,
  profileId: string | null,
  varKey: string
): string {
  return `${projectId}:${envId}:${profileId || 'base'}:${varKey.trim()}`;
}

async function dehydrateSecretsForSave(data: WorkspaceData): Promise<WorkspaceData> {
  if (!isKeychainEnabled()) return data;
  const cloned = structuredClone(data);
  for (const proj of cloned.projects || []) {
    for (const env of proj.environments || []) {
      const lists: Array<{ profileId: string | null; vars: KeyValueRow[] }> = [
        { profileId: null, vars: env.variables || [] },
        ...(env.profiles || []).map((p) => ({ profileId: p.id, vars: p.variables || [] })),
      ];
      for (const list of lists) {
        for (const row of list.vars) {
          if (row.isSecret && row.key.trim() && row.value && row.value !== KEYCHAIN_PLACEHOLDER) {
            const account = makeKeychainAccount(proj.id, env.id, list.profileId, row.key);
            try {
              await invoke('save_secret', { account, secret: row.value });
              row.value = KEYCHAIN_PLACEHOLDER;
            } catch {
              // Keep in workspace if OS keychain is unavailable
            }
          }
        }
      }
    }
  }
  return cloned;
}

async function hydrateSecretsOnLoad(data: WorkspaceData): Promise<void> {
  if (!isKeychainEnabled()) return;
  for (const proj of data.projects || []) {
    for (const env of proj.environments || []) {
      const lists: Array<{ profileId: string | null; vars: KeyValueRow[] }> = [
        { profileId: null, vars: env.variables || [] },
        ...(env.profiles || []).map((p) => ({ profileId: p.id, vars: p.variables || [] })),
      ];
      for (const list of lists) {
        for (const row of list.vars) {
          if (row.isSecret && row.key.trim() && row.value === KEYCHAIN_PLACEHOLDER) {
            const account = makeKeychainAccount(proj.id, env.id, list.profileId, row.key);
            try {
              const secret = await invoke<string | null>('get_secret', { account });
              if (secret !== null) {
                row.value = secret;
              }
            } catch {
              // Leave placeholder if keychain read fails
            }
          }
        }
      }
    }
  }
}

async function persistWorkspace(): Promise<void> {
  try {
    if (workspace.projects.length > 0) {
      const activeProj = getActiveProject();
      if (tabsByProject[activeProj.id]) {
        syncCurrentDraftToTab();
      }
      workspace.projects.forEach((p) => {
        const store = tabsByProject[p.id];
        if (store && store.tabs.length > 0) {
          p.openTabs = store.tabs.map((t) => structuredClone(t.draft));
          const activeIdx = store.tabs.findIndex((t) => t.tabId === store.activeTabId);
          p.activeTabIndex = activeIdx >= 0 ? activeIdx : 0;
        }
      });
    }
    const payload = await dehydrateSecretsForSave(workspace);
    await invoke('save_workspace_data', { data: payload });
  } catch (err) {
    console.error('Failed to save workspace:', err);
  }
}

async function loadWorkspace(): Promise<void> {
  try {
    const data = await invoke<WorkspaceData>('load_workspace_data');
    if (Array.isArray(data.projects) && data.projects.length > 0) {
      await hydrateSecretsOnLoad(data);
      workspace = {
        activeProjectId: data.activeProjectId || data.projects[0].id,
        projects: data.projects,
      };
    } else {
      // Migrate legacy flat history/saved into Default Project
      const def = createDefaultProject();
      def.history = Array.isArray(data.history) ? data.history : [];
      def.saved = Array.isArray(data.saved) ? data.saved : [];
      workspace = {
        activeProjectId: def.id,
        projects: [def],
      };
    }
  } catch (err) {
    console.error('Failed to load workspace:', err);
    const def = createDefaultProject();
    workspace = { activeProjectId: def.id, projects: [def] };
  }

  // Restore open tabs per project
  workspace.projects.forEach((p) => {
    if (Array.isArray(p.openTabs) && p.openTabs.length > 0) {
      const restoredTabs: OpenTab[] = p.openTabs.map((d) => ({
        tabId: uid(),
        draft: structuredClone(d),
        response: null,
        error: null,
        extractedVars: [],
        isSending: false,
      }));
      const idx = Math.max(0, Math.min(p.activeTabIndex || 0, restoredTabs.length - 1));
      tabsByProject[p.id] = {
        tabs: restoredTabs,
        activeTabId: restoredTabs[idx].tabId,
      };
    }
  });

  const activeTab = getActiveTab();
  lastResponse = activeTab.response;
  loadDraftIntoUi(activeTab.draft);
  renderProjectAndEnvSelectors();
  renderRequestTabs();
  renderResponse();
}

function renderProjectAndEnvSelectors(): void {
  const activeProj = getActiveProject();

  projectSelectEl.innerHTML = '';
  workspace.projects.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    opt.selected = p.id === activeProj.id;
    projectSelectEl.appendChild(opt);
  });
  btnDeleteProjectEl.disabled = workspace.projects.length <= 1;

  envSelectEl.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'No Environment';
  noneOpt.selected = !activeProj.activeEnvId;
  envSelectEl.appendChild(noneOpt);

  activeProj.environments.forEach((env) => {
    const opt = document.createElement('option');
    opt.value = env.id;
    opt.textContent = env.name;
    opt.selected = env.id === activeProj.activeEnvId;
    envSelectEl.appendChild(opt);
  });

  const activeEnv = activeProj.environments.find((e) => e.id === activeProj.activeEnvId);
  const profiles = activeEnv?.profiles || [];
  profileSelectEl.innerHTML = '';
  if (activeEnv && profiles.length > 0) {
    profileSelectEl.style.display = 'inline-block';
    const baseOpt = document.createElement('option');
    baseOpt.value = '';
    baseOpt.textContent = 'Profile: Base only';
    baseOpt.selected = !activeEnv.activeProfileId;
    profileSelectEl.appendChild(baseOpt);
    profiles.forEach((prof) => {
      const opt = document.createElement('option');
      opt.value = prof.id;
      opt.textContent = `👤 ${prof.name}`;
      opt.selected = prof.id === activeEnv.activeProfileId;
      profileSelectEl.appendChild(opt);
    });
  } else {
    profileSelectEl.style.display = 'none';
  }

  const cookiesOn = Boolean(activeProj.useCookies);
  btnCookiesEl.textContent = cookiesOn ? 'Cookies: On' : 'Cookies: Off';
  btnCookiesEl.classList.toggle('btn-cookies-on', cookiesOn);

  const sslIgnored = Boolean(activeProj.ignoreSsl);
  btnSslEl.textContent = sslIgnored ? 'SSL: Ignore' : 'SSL: On';
  btnSslEl.classList.toggle('btn-ssl-ignore', sslIgnored);

  optionsBadgeDotEl.style.display = cookiesOn || sslIgnored ? 'inline-block' : 'none';
}

function syncUrlToParams(): void {
  const raw = reqUrlEl.value.trim();
  const qIndex = raw.indexOf('?');
  if (qIndex === -1) return;

  const queryStr = raw.slice(qIndex + 1);
  const searchParams = new URLSearchParams(queryStr);
  const parsed: KeyValueRow[] = [];
  searchParams.forEach((value, key) => {
    parsed.push({ key, value, enabled: true });
  });
  if (parsed.length === 0) {
    parsed.push({ key: '', value: '', enabled: true });
  }
  currentDraft.params = parsed;
  renderKvTable(paramsTableEl, currentDraft.params, onParamsChanged);
  updateIndicators();
}

function syncParamsToUrl(): void {
  const raw = reqUrlEl.value;
  const qIndex = raw.indexOf('?');
  const base = qIndex === -1 ? raw : raw.slice(0, qIndex);
  const active = currentDraft.params.filter((p) => p.enabled && p.key.trim() !== '');
  if (active.length === 0) {
    reqUrlEl.value = base;
  } else {
    const sp = new URLSearchParams();
    for (const p of active) {
      sp.append(p.key.trim(), p.value);
    }
    reqUrlEl.value = `${base}?${sp.toString()}`;
  }
  currentDraft.url = reqUrlEl.value;
  syncUrlHighlight();
}

function onParamsChanged(): void {
  syncParamsToUrl();
  updateIndicators();
}

const COMMON_HEADER_KEYS = [
  'Accept',
  'Authorization',
  'Cache-Control',
  'Content-Type',
  'Cookie',
  'Origin',
  'Pragma',
  'Referer',
  'User-Agent',
  'X-Api-Key',
  'X-Request-Id',
  'X-Requested-With',
];

const COMMON_CONTENT_TYPES = [
  'application/json',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
  'text/html',
  'application/xml',
];

function updateCustomListAutocomplete(
  target: HTMLInputElement,
  candidates: string[]
): void {
  if (/\{\{[^}]*$/.test(target.value.slice(0, target.selectionStart || 0))) {
    return; // let {{var}} autocomplete handle it
  }
  const q = target.value.trim().toLowerCase();
  const items = candidates
    .filter((c) => !q || c.toLowerCase().includes(q))
    .map((c) => ({ key: c, value: '' }));
  if (items.length === 0 || (items.length === 1 && items[0].key.toLowerCase() === q)) {
    hideAutocomplete();
    return;
  }
  acState = {
    target,
    startIdx: 0,
    replaceEnd: target.value.length,
    items,
    selectedIdx: 0,
    plainVarName: true,
  };
  renderAutocomplete();
}

function createKvInputField(
  initialValue: string,
  placeholder: string,
  highlightVars: boolean,
  onInputVal: (val: string) => void,
  getSuggestions?: () => string[]
): HTMLElement {
  if (!highlightVars) {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.value = initialValue;
    input.spellcheck = false;
    input.addEventListener('input', () => onInputVal(input.value));
    return input;
  }

  const wrap = document.createElement('div');
  wrap.className = 'kv-hl-wrap';

  const pre = document.createElement('pre');
  pre.className = 'kv-hl-pre';
  pre.setAttribute('aria-hidden', 'true');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'kv-hl-input';
  input.placeholder = placeholder;
  input.value = initialValue;
  input.spellcheck = false;

  const sync = () => {
    pre.innerHTML = highlightEnvVarsInHtml(escapeHtml(input.value));
    pre.scrollLeft = input.scrollLeft;
  };
  sync();

  input.addEventListener('input', () => {
    onInputVal(input.value);
    sync();
    if (getSuggestions) {
      const list = getSuggestions();
      if (list.length > 0) updateCustomListAutocomplete(input, list);
    }
  });
  if (getSuggestions) {
    input.addEventListener('focus', () => {
      const list = getSuggestions();
      if (list.length > 0 && !input.value.trim()) {
        updateCustomListAutocomplete(input, list);
      }
    });
  }
  input.addEventListener('scroll', () => {
    pre.scrollLeft = input.scrollLeft;
  });
  attachEnvVarInteraction(input);

  wrap.append(pre, input);
  return wrap;
}

function renderKvTable(
  container: HTMLElement,
  rows: KeyValueRow[],
  onChange: () => void,
  keyPlaceholder = 'Key',
  valPlaceholder = 'Value',
  highlightVars = true
): void {
  const isHeadersTable = container === headersTableEl;
  container.innerHTML = '';
  rows.forEach((row, idx) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'kv-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = row.enabled;
    cb.addEventListener('change', () => {
      row.enabled = cb.checked;
      onChange();
    });

    const keyField = createKvInputField(
      row.key,
      keyPlaceholder,
      highlightVars,
      (val) => {
        row.key = val;
        onChange();
      },
      isHeadersTable ? () => COMMON_HEADER_KEYS : undefined
    );

    const valField = createKvInputField(
      row.value,
      valPlaceholder,
      highlightVars,
      (val) => {
        row.value = val;
        onChange();
      },
      isHeadersTable
        ? () => (row.key.trim().toLowerCase() === 'content-type' ? COMMON_CONTENT_TYPES : [])
        : undefined
    );

    const delBtn = document.createElement('button');
    delBtn.className = 'kv-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove row';
    delBtn.addEventListener('click', () => {
      rows.splice(idx, 1);
      if (rows.length === 0) {
        rows.push({ key: '', value: '', enabled: true });
      }
      renderKvTable(container, rows, onChange, keyPlaceholder, valPlaceholder, highlightVars);
      onChange();
    });

    rowEl.append(cb, keyField, valField, delBtn);
    container.appendChild(rowEl);
  });
}

function renderExtractTable(rules: ExtractRule[]): void {
  extractTableEl.innerHTML = '';
  rules.forEach((rule, idx) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'kv-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = rule.enabled;
    cb.addEventListener('change', () => {
      rule.enabled = cb.checked;
      updateIndicators();
    });

    const varInput = document.createElement('input');
    varInput.type = 'text';
    varInput.placeholder = 'Env Variable (e.g. token)';
    varInput.value = rule.envVar;
    varInput.spellcheck = false;
    varInput.addEventListener('input', () => {
      rule.envVar = varInput.value;
      updateIndicators();
    });
    attachPlainEnvAutocomplete(varInput);

    const pathInput = document.createElement('input');
    pathInput.type = 'text';
    pathInput.placeholder = 'JSON Path (e.g. data.token)';
    pathInput.value = rule.jsonPath;
    pathInput.spellcheck = false;
    pathInput.addEventListener('input', () => {
      rule.jsonPath = pathInput.value;
      updateIndicators();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'kv-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove rule';
    delBtn.addEventListener('click', () => {
      rules.splice(idx, 1);
      if (rules.length === 0) {
        rules.push({ envVar: '', jsonPath: '', enabled: true });
      }
      renderExtractTable(rules);
      updateIndicators();
    });

    rowEl.append(cb, varInput, pathInput, delBtn);
    extractTableEl.appendChild(rowEl);
  });
}

function extractByJsonPath(root: unknown, rawPath: string): unknown {
  let path = rawPath.trim();
  if (!path) return undefined;
  if (path.startsWith('$.')) {
    path = path.slice(2);
  } else if (path.startsWith('$')) {
    path = path.slice(1);
  }
  if (!path) return root;

  // Convert bracket notation items[0].id or items["key"] into dot segments
  const normalized = path
    .replace(/\[(['"]?)([^\]]+?)\1\]/g, '.$2')
    .replace(/^\.+/, '');
  const segments = normalized.split('.').filter(Boolean);

  let curr: unknown = root;
  for (const seg of segments) {
    if (curr === null || curr === undefined) return undefined;
    if (Array.isArray(curr)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= curr.length) return undefined;
      curr = curr[idx];
    } else if (typeof curr === 'object') {
      const rec = curr as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(rec, seg)) return undefined;
      curr = rec[seg];
    } else {
      return undefined;
    }
  }
  return curr;
}

function applyResponseExtractions(
  draft: RequestDraft,
  res: HttpResponsePayload
): ExtractedItem[] {
  const rules = (draft.extracts || []).filter(
    (r) => r.enabled && r.envVar.trim() && r.jsonPath.trim()
  );
  if (rules.length === 0) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    return [];
  }

  const proj = getActiveProject();
  if (proj.environments.length === 0) {
    const defEnv: EnvironmentConfig = {
      id: uid(),
      name: 'Local',
      variables: [],
    };
    proj.environments.push(defEnv);
    proj.activeEnvId = defEnv.id;
  } else if (!proj.activeEnvId) {
    proj.activeEnvId = proj.environments[0].id;
  }

  const targetEnv = proj.environments.find((e) => e.id === proj.activeEnvId);
  if (!targetEnv) return [];

  const activeProfile =
    targetEnv.activeProfileId && targetEnv.profiles
      ? targetEnv.profiles.find((p) => p.id === targetEnv.activeProfileId) || null
      : null;

  const updated: ExtractedItem[] = [];
  for (const rule of rules) {
    const varName = rule.envVar.trim();
    const val = extractByJsonPath(parsed, rule.jsonPath);
    if (val === undefined) continue;

    const strVal =
      val === null
        ? 'null'
        : typeof val === 'object'
        ? JSON.stringify(val)
        : String(val);

    const profileMatch = activeProfile?.variables.find((v) => v.key.trim() === varName);
    const baseMatch = targetEnv.variables.find((v) => v.key.trim() === varName);
    const targetList =
      activeProfile && (profileMatch || !baseMatch)
        ? activeProfile.variables
        : targetEnv.variables;

    const existing = targetList.find((v) => v.key.trim() === varName);
    if (existing) {
      existing.value = strVal;
      existing.enabled = true;
    } else {
      const last = targetList[targetList.length - 1];
      if (last && !last.key.trim() && !last.value) {
        last.key = varName;
        last.value = strVal;
        last.enabled = true;
      } else {
        targetList.push({ key: varName, value: strVal, enabled: true });
      }
    }
    updated.push({ envVar: varName, jsonPath: rule.jsonPath.trim(), value: strVal });
  }

  if (updated.length > 0) {
    renderProjectAndEnvSelectors();
    refreshAllHighlights();
    void persistWorkspace();
  }
  return updated;
}

function createScriptEnvAdapter(): {
  adapter: ScriptEnvAdapter;
  flush: () => void;
} {
  const proj = getActiveProject();
  if (proj.environments.length === 0) {
    const defEnv: EnvironmentConfig = {
      id: uid(),
      name: 'Local',
      variables: [],
    };
    proj.environments.push(defEnv);
    proj.activeEnvId = defEnv.id;
  } else if (!proj.activeEnvId) {
    proj.activeEnvId = proj.environments[0].id;
  }

  const targetEnv = proj.environments.find((e) => e.id === proj.activeEnvId)!;
  const activeProfile =
    targetEnv.activeProfileId && targetEnv.profiles
      ? targetEnv.profiles.find((p) => p.id === targetEnv.activeProfileId) || null
      : null;

  let dirty = false;

  const adapter: ScriptEnvAdapter = {
    getVar(key: string): string | undefined {
      const k = key.trim();
      if (!k) return undefined;
      if (activeProfile) {
        const pRow = activeProfile.variables.find((v) => v.enabled && v.key.trim() === k);
        if (pRow) return pRow.value;
      }
      const bRow = targetEnv.variables.find((v) => v.enabled && v.key.trim() === k);
      return bRow ? bRow.value : undefined;
    },
    setVar(key: string, value: string): void {
      const k = key.trim();
      if (!k) return;
      const profileMatch = activeProfile?.variables.find((v) => v.key.trim() === k);
      const baseMatch = targetEnv.variables.find((v) => v.key.trim() === k);
      const targetList =
        activeProfile && (profileMatch || !baseMatch)
          ? activeProfile.variables
          : targetEnv.variables;

      const existing = targetList.find((v) => v.key.trim() === k);
      if (existing) {
        existing.value = value;
        existing.enabled = true;
      } else {
        const last = targetList[targetList.length - 1];
        if (last && !last.key.trim() && !last.value) {
          last.key = k;
          last.value = value;
          last.enabled = true;
        } else {
          targetList.push({ key: k, value, enabled: true });
        }
      }
      dirty = true;
    },
    unsetVar(key: string): void {
      const k = key.trim();
      if (!k) return;
      if (activeProfile) {
        const idx = activeProfile.variables.findIndex((v) => v.key.trim() === k);
        if (idx !== -1) {
          activeProfile.variables.splice(idx, 1);
          dirty = true;
        }
      }
      const idx = targetEnv.variables.findIndex((v) => v.key.trim() === k);
      if (idx !== -1) {
        targetEnv.variables.splice(idx, 1);
        dirty = true;
      }
    },
  };

  return {
    adapter,
    flush() {
      if (dirty) {
        dirty = false;
        renderProjectAndEnvSelectors();
        refreshAllHighlights();
        void persistWorkspace();
      }
    },
  };
}

function syncScriptHighlight(): void {
  const raw = scriptEditorEl.value;
  const padded = raw.endsWith('\n') ? `${raw} ` : raw;
  scriptHighlightEl.innerHTML = highlightJs(padded);
  scriptHighlightEl.style.display = 'block';
  scriptEditorEl.classList.add('is-highlighted');
  scriptHighlightEl.scrollTop = scriptEditorEl.scrollTop;
  scriptHighlightEl.scrollLeft = scriptEditorEl.scrollLeft;
}

function renderScriptsSection(): void {
  btnScriptPostEl.classList.toggle('active', activeScriptPhase === 'post');
  btnScriptPreEl.classList.toggle('active', activeScriptPhase === 'pre');
  scriptEditorEl.value =
    activeScriptPhase === 'post'
      ? currentDraft.postResponseScript || ''
      : currentDraft.preRequestScript || '';
  syncScriptHighlight();
}

function updateIndicators(): void {
  const pCount = currentDraft.params.filter((p) => p.enabled && p.key.trim()).length;
  const hCount = currentDraft.headers.filter((h) => h.enabled && h.key.trim()).length;
  const eCount = (currentDraft.extracts || []).filter(
    (r) => r.enabled && r.envVar.trim() && r.jsonPath.trim()
  ).length;
  const dCount = (currentDraft.dependsOn || []).length;
  paramsCountEl.textContent = pCount > 0 ? `(${pCount})` : '';
  headersCountEl.textContent = hCount > 0 ? `(${hCount})` : '';
  extractCountEl.textContent = eCount > 0 ? `(${eCount})` : '';
  dependsCountEl.textContent = dCount > 0 ? `(${dCount})` : '';
  bodyIndicatorEl.style.display = currentDraft.body.type !== 'none' ? 'inline-block' : 'none';
  authIndicatorEl.style.display = currentDraft.auth.type !== 'none' ? 'inline-block' : 'none';
  const hasPre = Boolean((currentDraft.preRequestScript || '').trim());
  const hasPost = Boolean((currentDraft.postResponseScript || '').trim());
  scriptsIndicatorEl.style.display = hasPre || hasPost ? 'inline-block' : 'none';
  preScriptDotEl.style.display = hasPre ? 'inline-block' : 'none';
  postScriptDotEl.style.display = hasPost ? 'inline-block' : 'none';
  if (workspace.projects.length > 0) {
    renderRequestTabs();
    scheduleWorkspacePersist();
  }
}

function updateMethodSelectClass(): void {
  reqMethodEl.className = `method-select method-${currentDraft.method}`;
}

function syncUrlHighlight(): void {
  const raw = reqUrlEl.value;
  urlHighlightEl.innerHTML = highlightEnvVarsInHtml(escapeHtml(raw));
  urlHighlightEl.scrollLeft = reqUrlEl.scrollLeft;
}

function syncBodyHighlight(): void {
  if (currentDraft.body.type === 'json' || currentDraft.body.type === 'raw') {
    const raw = bodyEditorEl.value;
    // Append trailing space when ending with newline so <pre> matches textarea height
    const padded = raw.endsWith('\n') ? `${raw} ` : raw;
    bodyHighlightEl.innerHTML =
      currentDraft.body.type === 'json'
        ? highlightJson(padded)
        : highlightEnvVarsInHtml(escapeHtml(padded));
    bodyHighlightEl.style.display = 'block';
    bodyEditorEl.classList.add('is-highlighted');
    bodyHighlightEl.scrollTop = bodyEditorEl.scrollTop;
    bodyHighlightEl.scrollLeft = bodyEditorEl.scrollLeft;
  } else {
    bodyHighlightEl.innerHTML = '';
    bodyHighlightEl.style.display = 'none';
    bodyEditorEl.classList.remove('is-highlighted');
  }
}

const multipartFileCache = new Map<string, number[]>();

function renderMultipartTable(fields: MultipartFieldRow[]): void {
  multipartTableEl.innerHTML = '';
  fields.forEach((field, idx) => {
    if (!field.id) field.id = uid();
    const rowEl = document.createElement('div');
    rowEl.className = 'mp-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = field.enabled;
    cb.addEventListener('change', () => {
      field.enabled = cb.checked;
      updateIndicators();
    });

    const keyField = createKvInputField(field.key, 'Key', true, (val) => {
      field.key = val;
      updateIndicators();
    });

    const typeSelect = document.createElement('select');
    typeSelect.className = 'mp-type-select';
    typeSelect.innerHTML = `<option value="text">Text</option><option value="file">File</option>`;
    typeSelect.value = field.fieldType;
    typeSelect.addEventListener('change', () => {
      field.fieldType = typeSelect.value as 'text' | 'file';
      renderMultipartTable(fields);
    });

    let valControl: HTMLElement;
    if (field.fieldType === 'file') {
      const fileWrap = document.createElement('div');
      fileWrap.className = 'mp-file-wrap';

      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.style.display = 'none';

      const pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.className = 'btn-secondary btn-xs';
      pickBtn.textContent = 'Choose';
      pickBtn.addEventListener('click', () => fileInput.click());

      const nameSpan = document.createElement('span');
      nameSpan.className = 'mp-file-name';
      const cached = multipartFileCache.get(field.id);
      nameSpan.textContent =
        field.fileName && cached
          ? `${field.fileName} (${formatBytes(cached.length)})`
          : field.fileName
          ? `${field.fileName} (re-select file)`
          : 'No file selected';

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const buf = await file.arrayBuffer();
        const bytes = Array.from(new Uint8Array(buf));
        multipartFileCache.set(field.id, bytes);
        field.fileName = file.name;
        nameSpan.textContent = `${file.name} (${formatBytes(bytes.length)})`;
      });

      fileWrap.append(fileInput, pickBtn, nameSpan);
      valControl = fileWrap;
    } else {
      valControl = createKvInputField(field.value, 'Value', true, (val) => {
        field.value = val;
        updateIndicators();
      });
    }

    const delBtn = document.createElement('button');
    delBtn.className = 'kv-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove field';
    delBtn.addEventListener('click', () => {
      multipartFileCache.delete(field.id);
      fields.splice(idx, 1);
      if (fields.length === 0) {
        fields.push({ id: uid(), key: '', value: '', fieldType: 'text', enabled: true });
      }
      renderMultipartTable(fields);
      updateIndicators();
    });

    rowEl.append(cb, keyField, typeSelect, valControl, delBtn);
    multipartTableEl.appendChild(rowEl);
  });
}

function renderBodySection(): void {
  const b = currentDraft.body;
  const radios = document.querySelectorAll<HTMLInputElement>('input[name="body-type"]');
  radios.forEach((r) => {
    r.checked = r.value === b.type;
  });

  bodyNoneMsgEl.style.display = b.type === 'none' ? 'block' : 'none';
  bodyEditorWrapEl.style.display = b.type === 'json' || b.type === 'raw' ? 'block' : 'none';
  bodyUrlencodedWrapEl.style.display = b.type === 'urlencoded' ? 'block' : 'none';
  bodyMultipartWrapEl.style.display = b.type === 'multipart' ? 'block' : 'none';
  btnFormatJsonEl.style.display = b.type === 'json' ? 'inline-block' : 'none';
  rawContentTypeEl.style.display = b.type === 'raw' ? 'inline-block' : 'none';

  if (b.type === 'json') {
    bodyEditorEl.value = b.content;
    bodyEditorEl.placeholder = '{\n  "key": "value"\n}';
  } else if (b.type === 'raw') {
    bodyEditorEl.value = b.content;
    bodyEditorEl.placeholder = 'Raw request body...';
    rawContentTypeEl.value = b.content_type;
  } else if (b.type === 'urlencoded') {
    renderKvTable(urlencodedTableEl, b.fields, updateIndicators);
  } else if (b.type === 'multipart') {
    renderMultipartTable(b.fields);
  }
  syncBodyHighlight();
  updateIndicators();
}

function syncAuthHighlights(): void {
  authBearerHighlightEl.innerHTML = highlightEnvVarsInHtml(escapeHtml(authBearerTokenEl.value));
  authBearerHighlightEl.scrollLeft = authBearerTokenEl.scrollLeft;

  authBasicUserHighlightEl.innerHTML = highlightEnvVarsInHtml(escapeHtml(authBasicUserEl.value));
  authBasicUserHighlightEl.scrollLeft = authBasicUserEl.scrollLeft;

  authBasicPassEl.classList.toggle('has-env-var', /\{\{.*?\}\}/.test(authBasicPassEl.value));
}

function renderAuthSection(): void {
  const a = currentDraft.auth;
  authTypeEl.value = a.type;
  authBearerFieldsEl.style.display = a.type === 'bearer' ? 'flex' : 'none';
  authBasicFieldsEl.style.display = a.type === 'basic' ? 'flex' : 'none';

  if (a.type === 'bearer') {
    authBearerTokenEl.value = a.token;
  } else if (a.type === 'basic') {
    authBasicUserEl.value = a.username;
    authBasicPassEl.value = a.password;
  }
  syncAuthHighlights();
  updateIndicators();
}

function loadDraftIntoUi(draft: RequestDraft): void {
  currentDraft = structuredClone(draft);
  reqMethodEl.value = currentDraft.method;
  updateMethodSelectClass();
  reqUrlEl.value = currentDraft.url;
  syncUrlHighlight();
  reqTimeoutEl.value = String(Math.round((currentDraft.timeout_ms || 30_000) / 1000));

  if (currentDraft.params.length === 0) {
    currentDraft.params.push({ key: '', value: '', enabled: true });
  }
  if (currentDraft.headers.length === 0) {
    currentDraft.headers.push({ key: '', value: '', enabled: true });
  }
  if (!currentDraft.extracts || currentDraft.extracts.length === 0) {
    currentDraft.extracts = [{ envVar: '', jsonPath: '', enabled: true }];
  }

  renderKvTable(paramsTableEl, currentDraft.params, onParamsChanged);
  renderKvTable(headersTableEl, currentDraft.headers, updateIndicators);
  renderBodySection();
  renderAuthSection();
  renderExtractTable(currentDraft.extracts);
  renderDependsSection();
  renderScriptsSection();
  renderSidebar();
}

function renderDependsSection(): void {
  const proj = getActiveProject();
  if (!currentDraft.dependsOn) currentDraft.dependsOn = [];
  const deps = currentDraft.dependsOn;
  dependsRetry401CbEl.checked = Boolean(currentDraft.retryDepsOn401);

  const existingIds = new Set(deps.map((d) => d.requestId));
  dependsAddSelectEl.innerHTML = '';
  const available = proj.saved.filter(
    (s) => s.id !== currentDraft.id && !existingIds.has(s.id)
  );
  if (available.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(No other saved requests available)';
    dependsAddSelectEl.appendChild(opt);
    btnAddDependEl.disabled = true;
  } else {
    btnAddDependEl.disabled = false;
    available.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.id;
      const prefix = s.folder ? `[${s.folder}] ` : '';
      opt.textContent = `${s.method} · ${prefix}${s.name || s.url || 'Untitled'}`;
      dependsAddSelectEl.appendChild(opt);
    });
  }

  dependsListEl.innerHTML = '';
  if (deps.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'padding:14px; text-align:center; color:var(--text-dim); font-size:12px; border:1px dashed var(--border); border-radius:6px;';
    empty.textContent = 'No dependencies configured.';
    dependsListEl.appendChild(empty);
    updateIndicators();
    return;
  }

  const byId = new Map(proj.saved.map((s) => [s.id, s]));
  deps.forEach((dep, idx) => {
    const target = byId.get(dep.requestId);
    const row = document.createElement('div');
    row.className = 'depends-row';

    const idxSpan = document.createElement('span');
    idxSpan.className = 'runner-idx';
    idxSpan.textContent = String(idx + 1);

    const methodSpan = document.createElement('span');
    methodSpan.className = `method-tag method-${target ? target.method : 'GET'}`;
    methodSpan.textContent = target ? target.method : '?';

    const info = document.createElement('div');
    info.className = 'depends-info';
    const title = document.createElement('div');
    title.className = 'depends-title';
    if (target) {
      const prefix = target.folder ? `[${target.folder}] ` : '';
      title.textContent = `${prefix}${target.name || target.url || 'Untitled'}`;
    } else {
      title.textContent = '(Missing saved request)';
      title.style.color = 'var(--red)';
    }

    const varsEl = document.createElement('div');
    varsEl.className = 'depends-vars';
    if (target) {
      const extracted = (target.extracts || [])
        .filter((r) => r.enabled && r.envVar.trim() && r.jsonPath.trim())
        .map((r) => `{{${r.envVar.trim()}}}`);
      varsEl.textContent =
        extracted.length > 0
          ? `Extracts: ${extracted.join(', ')}`
          : 'No extract rules on this request';
    }
    info.append(title, varsEl);

    const skipLabel = document.createElement('label');
    skipLabel.className = 'qe-check';
    skipLabel.style.cssText = 'font-size:11.5px; white-space:nowrap;';
    skipLabel.setAttribute('data-tip', 'Skip if extracted variables already exist in active Environment');
    const skipCb = document.createElement('input');
    skipCb.type = 'checkbox';
    skipCb.checked = Boolean(dep.onlyIfMissing);
    skipCb.addEventListener('change', () => {
      dep.onlyIfMissing = skipCb.checked;
      updateIndicators();
    });
    const skipTxt = document.createElement('span');
    skipTxt.textContent = 'Only if missing';
    skipLabel.append(skipCb, skipTxt);

    const upBtn = document.createElement('button');
    upBtn.className = 'btn-ghost btn-xs';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      const [moved] = deps.splice(idx, 1);
      deps.splice(idx - 1, 0, moved);
      renderDependsSection();
    });

    const downBtn = document.createElement('button');
    downBtn.className = 'btn-ghost btn-xs';
    downBtn.textContent = '↓';
    downBtn.disabled = idx === deps.length - 1;
    downBtn.addEventListener('click', () => {
      const [moved] = deps.splice(idx, 1);
      deps.splice(idx + 1, 0, moved);
      renderDependsSection();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-ghost btn-xs text-red';
    delBtn.textContent = '×';
    delBtn.title = 'Remove dependency';
    delBtn.addEventListener('click', () => {
      deps.splice(idx, 1);
      renderDependsSection();
    });

    row.append(idxSpan, methodSpan, info, skipLabel, upBtn, downBtn, delBtn);
    dependsListEl.appendChild(row);
  });

  updateIndicators();
}

btnAddDependEl.addEventListener('click', () => {
  const reqId = dependsAddSelectEl.value;
  if (!reqId) return;
  if (!currentDraft.dependsOn) currentDraft.dependsOn = [];
  if (!currentDraft.dependsOn.some((d) => d.requestId === reqId)) {
    currentDraft.dependsOn.push({ requestId: reqId, onlyIfMissing: true });
  }
  renderDependsSection();
});

dependsRetry401CbEl.addEventListener('change', () => {
  currentDraft.retryDepsOn401 = dependsRetry401CbEl.checked;
  updateIndicators();
});

let draggingSavedId: string | null = null;

function createSidebarItemRow(item: RequestDraft, proj: Project): HTMLDivElement {
  const row = document.createElement('div');
  row.className = `sidebar-item${item.id === currentDraft.id ? ' active' : ''}`;
  if (sidebarTab === 'saved') {
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      draggingSavedId = item.id;
      e.dataTransfer?.setData('text/plain', item.id);
    });
    row.addEventListener('dragend', () => {
      draggingSavedId = null;
      document
        .querySelectorAll('.drag-over, .drag-over-root, .drag-insert-before, .drag-insert-after')
        .forEach((el) => {
          el.classList.remove('drag-over', 'drag-over-root', 'drag-insert-before', 'drag-insert-after');
        });
    });
    row.addEventListener('dragover', (e) => {
      if (!draggingSavedId || draggingSavedId === item.id) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = row.getBoundingClientRect();
      const isBefore = e.clientY - rect.top < rect.height / 2;
      row.classList.toggle('drag-insert-before', isBefore);
      row.classList.toggle('drag-insert-after', !isBefore);
    });
    row.addEventListener('dragleave', () => {
      row.classList.remove('drag-insert-before', 'drag-insert-after');
    });
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const insertBefore = row.classList.contains('drag-insert-before');
      row.classList.remove('drag-insert-before', 'drag-insert-after');
      if (!draggingSavedId || draggingSavedId === item.id) return;
      const fromIdx = proj.saved.findIndex((x) => x.id === draggingSavedId);
      if (fromIdx === -1) return;
      const [moved] = proj.saved.splice(fromIdx, 1);
      if (item.folder) {
        moved.folder = item.folder;
      } else {
        delete moved.folder;
      }
      const targetIdx = proj.saved.findIndex((x) => x.id === item.id);
      const insertIdx = targetIdx === -1 ? proj.saved.length : insertBefore ? targetIdx : targetIdx + 1;
      proj.saved.splice(insertIdx, 0, moved);
      draggingSavedId = null;
      renderSidebar();
      await persistWorkspace();
    });
  }

  const methodSpan = document.createElement('span');
  methodSpan.className = `method-tag method-${item.method}`;
  methodSpan.textContent = item.method;

  const info = document.createElement('div');
  info.className = 'sidebar-item-info';

  const title = document.createElement('div');
  title.className = 'sidebar-item-title';
  title.textContent = item.name || item.url || 'Untitled Request';

  const sub = document.createElement('div');
  sub.className = 'sidebar-item-url';
  sub.textContent = item.url || '(empty URL)';

  info.append(title, sub);

  const del = document.createElement('button');
  del.className = 'sidebar-item-del';
  del.textContent = '×';
  del.title = 'Delete';
  del.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (sidebarTab === 'saved') {
      const label = item.name || item.url || 'Untitled Request';
      const ok = await openConfirmModal(
        'Delete Request',
        `Delete saved request "${item.method} ${label}"?`,
        'Delete Request'
      );
      if (!ok) return;
      proj.saved = proj.saved.filter((x) => x.id !== item.id);
    } else {
      proj.history = proj.history.filter((x) => x.id !== item.id);
    }
    renderSidebar();
    await persistWorkspace();
  });

  row.addEventListener('click', () => {
    openDraftInTab(item);
  });

  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openSidebarContextMenu(item, proj, e.clientX, e.clientY);
  });

  row.append(methodSpan, info);

  if (sidebarTab === 'history' && item.lastStatus !== undefined) {
    const badge = document.createElement('span');
    const s = item.lastStatus;
    const cls = s >= 200 && s < 300 ? 'h-2xx' : s >= 300 && s < 400 ? 'h-3xx' : s >= 400 && s < 500 ? 'h-4xx' : 'h-5xx';
    badge.className = `history-meta-badge ${cls}`;
    badge.textContent =
      item.lastDurationMs !== undefined ? `${s} · ${item.lastDurationMs}ms` : String(s);
    row.appendChild(badge);
  }

  row.appendChild(del);
  return row;
}

function renderSidebar(): void {
  const proj = getActiveProject();
  const flows = proj.flows || [];
  savedCountEl.textContent = String(proj.saved.length);
  flowsCountEl.textContent = String(flows.length);
  historyCountEl.textContent = String(proj.history.length);
  btnAddFolderEl.style.display = sidebarTab === 'saved' ? 'inline-block' : 'none';
  btnBulkReplaceEl.style.display = sidebarTab === 'saved' ? 'inline-block' : 'none';
  btnDedupeRequestsEl.style.display = sidebarTab === 'saved' ? 'inline-block' : 'none';
  btnAddFlowEl.style.display = sidebarTab === 'flows' ? 'inline-block' : 'none';
  btnClearSidebarEl.style.display =
    sidebarTab === 'history' && proj.history.length > 0 ? 'inline-block' : 'none';

  const query = sidebarSearchEl.value.trim().toLowerCase();
  sidebarListEl.innerHTML = '';

  if (sidebarTab === 'flows') {
    const filteredFlows = query
      ? flows.filter((f) => f.name.toLowerCase().includes(query))
      : flows;
    if (filteredFlows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sidebar-empty';
      empty.textContent = 'No flows yet. Click "+ Flow" to build a reusable request sequence.';
      sidebarListEl.appendChild(empty);
      return;
    }
    filteredFlows.forEach((flow) => {
      const row = document.createElement('div');
      row.className = 'sb-flow-row';

      const icon = document.createElement('span');
      icon.textContent = '⚡';
      icon.style.fontSize = '12px';

      const info = document.createElement('div');
      info.className = 'sidebar-item-info';
      const title = document.createElement('div');
      title.className = 'sidebar-item-title';
      title.textContent = flow.name;
      const sub = document.createElement('div');
      sub.className = 'sidebar-item-url';
      sub.textContent = `${flow.requestIds.length} step${flow.requestIds.length === 1 ? '' : 's'}`;
      info.append(title, sub);

      const actions = document.createElement('span');
      actions.className = 'sb-flow-actions';

      const runBtn = document.createElement('button');
      runBtn.className = 'btn-ghost btn-xs';
      runBtn.textContent = '▶';
      runBtn.setAttribute('data-tip', 'Open & Run Flow');
      runBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFlowRunner(flow.id);
      });

      const renameBtn = document.createElement('button');
      renameBtn.className = 'btn-ghost btn-xs';
      renameBtn.textContent = '✎';
      renameBtn.title = 'Rename Flow';
      renameBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextName = await openPromptModal('Rename Flow', flow.name, 'Flow name...');
        if (!nextName || nextName === flow.name) return;
        flow.name = nextName;
        renderSidebar();
        await persistWorkspace();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-ghost btn-xs';
      delBtn.textContent = '×';
      delBtn.title = 'Delete Flow';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        proj.flows = (proj.flows || []).filter((f) => f.id !== flow.id);
        renderSidebar();
        await persistWorkspace();
      });

      actions.append(runBtn, renameBtn, delBtn);
      row.append(icon, info, actions);
      row.addEventListener('click', () => openFlowRunner(flow.id));
      sidebarListEl.appendChild(row);
    });
    return;
  }

  const list = sidebarTab === 'saved' ? proj.saved : proj.history;
  const filtered = query
    ? list.filter(
        (item) =>
          item.url.toLowerCase().includes(query) ||
          item.name.toLowerCase().includes(query) ||
          item.method.toLowerCase().includes(query) ||
          (item.folder || '').toLowerCase().includes(query)
      )
    : list;

  if (sidebarTab === 'history') {
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sidebar-empty';
      empty.textContent = 'No request history in this project.';
      sidebarListEl.appendChild(empty);
      return;
    }
    filtered.forEach((item) => sidebarListEl.appendChild(createSidebarItemRow(item, proj)));
    return;
  }

  // Saved tab with Folders
  const folderNames = new Set<string>(proj.folders || []);
  filtered.forEach((item) => {
    if (item.folder) folderNames.add(item.folder);
  });

  const sortedFolders = Array.from(folderNames).sort((a, b) => a.localeCompare(b));
  const collapsed = new Set<string>(proj.collapsedFolders || []);
  const rootItems = filtered.filter((item) => !item.folder);

  if (sortedFolders.length === 0 && rootItems.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    empty.textContent = `No saved requests in this project. Click Save (${MOD_LABEL}S).`;
    sidebarListEl.appendChild(empty);
    return;
  }

  sortedFolders.forEach((folderName) => {
    const itemsInFolder = filtered.filter((item) => item.folder === folderName);
    if (query && itemsInFolder.length === 0) return;

    const folderWrap = document.createElement('div');
    folderWrap.className = 'sb-folder';

    const isCollapsed = !query && collapsed.has(folderName);
    const header = document.createElement('div');
    header.className = 'sb-folder-header';

    const arrow = document.createElement('span');
    arrow.className = 'sb-folder-arrow';
    arrow.textContent = isCollapsed ? '▶' : '▼';

    const nameEl = document.createElement('span');
    nameEl.className = 'sb-folder-name';
    nameEl.textContent = `${folderName} (${itemsInFolder.length})`;

    const actions = document.createElement('span');
    actions.className = 'sb-folder-actions';

    const runBtn = document.createElement('button');
    runBtn.className = 'btn-ghost btn-xs';
    runBtn.textContent = '▶';
    runBtn.setAttribute('data-tip', 'Run all requests in folder');
    runBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFolderRunner(folderName);
    });

    const renameBtn = document.createElement('button');
    renameBtn.className = 'btn-ghost btn-xs';
    renameBtn.textContent = '✎';
    renameBtn.title = 'Rename Folder';
    renameBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextName = await openPromptModal('Rename Folder', folderName, 'Folder name...');
      if (!nextName || nextName === folderName) return;
      proj.folders = (proj.folders || []).map((f) => (f === folderName ? nextName : f));
      if (!proj.folders.includes(nextName)) proj.folders.push(nextName);
      proj.saved.forEach((item) => {
        if (item.folder === folderName) item.folder = nextName;
      });
      if (proj.collapsedFolders) {
        proj.collapsedFolders = proj.collapsedFolders.map((f) =>
          f === folderName ? nextName : f
        );
      }
      renderSidebar();
      await persistWorkspace();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-ghost btn-xs';
    delBtn.textContent = '×';
    delBtn.title = 'Delete Folder (keep requests)';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const count = itemsInFolder.length;
      const ok = await openConfirmModal(
        'Delete Folder',
        count > 0
          ? `Delete folder "${folderName}"? Its ${count} request${count === 1 ? '' : 's'} will be moved out to root.`
          : `Delete empty folder "${folderName}"?`,
        'Delete Folder'
      );
      if (!ok) return;
      proj.folders = (proj.folders || []).filter((f) => f !== folderName);
      proj.saved.forEach((item) => {
        if (item.folder === folderName) delete item.folder;
      });
      renderSidebar();
      await persistWorkspace();
    });

    actions.append(runBtn, renameBtn, delBtn);
    header.append(arrow, nameEl, actions);

    header.addEventListener('click', async () => {
      const set = new Set(proj.collapsedFolders || []);
      if (set.has(folderName)) set.delete(folderName);
      else set.add(folderName);
      proj.collapsedFolders = Array.from(set);
      renderSidebar();
      await persistWorkspace();
    });

    // Drop target to move request into this folder
    header.addEventListener('dragover', (e) => {
      if (!draggingSavedId) return;
      e.preventDefault();
      header.classList.add('drag-over');
    });
    header.addEventListener('dragleave', () => {
      header.classList.remove('drag-over');
    });
    header.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      header.classList.remove('drag-over');
      if (!draggingSavedId) return;
      const targetItem = proj.saved.find((x) => x.id === draggingSavedId);
      if (targetItem) {
        targetItem.folder = folderName;
        if (currentDraft.id === targetItem.id) {
          currentDraft.folder = folderName;
        }
        renderSidebar();
        await persistWorkspace();
      }
    });

    folderWrap.appendChild(header);

    if (!isCollapsed && itemsInFolder.length > 0) {
      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'sb-folder-items';
      itemsInFolder.forEach((item) => itemsWrap.appendChild(createSidebarItemRow(item, proj)));
      folderWrap.appendChild(itemsWrap);
    }

    sidebarListEl.appendChild(folderWrap);
  });

  rootItems.forEach((item) => sidebarListEl.appendChild(createSidebarItemRow(item, proj)));

  if (sortedFolders.length > 0) {
    const rootHint = document.createElement('div');
    rootHint.className = 'sb-root-drop-hint';
    rootHint.textContent = 'Drop here to move request out of folder';
    sidebarListEl.appendChild(rootHint);
  }
}

function jsonValueToEnvString(val: unknown): string {
  if (val === null) return 'null';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function buildChildJsonPath(parentPath: string, keyOrIndex: string | number): string {
  if (typeof keyOrIndex === 'number') {
    return `${parentPath}[${keyOrIndex}]`;
  }
  const safeIdent = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(keyOrIndex);
  if (!parentPath) {
    return safeIdent ? keyOrIndex : `[${JSON.stringify(keyOrIndex)}]`;
  }
  return safeIdent
    ? `${parentPath}.${keyOrIndex}`
    : `${parentPath}[${JSON.stringify(keyOrIndex)}]`;
}

function suggestVarNameFromPath(jsonPath: string): string {
  const cleaned = jsonPath.replace(/\[\d+\]/g, '');
  const parts = cleaned.split('.').filter(Boolean);
  const last = parts[parts.length - 1] || 'extracted_val';
  return last.replace(/[^a-zA-Z0-9_.-]/g, '_') || 'extracted_val';
}

let qeCurrentValueStr = '';

function openQuickExtractModal(jsonPath: string, rawVal: unknown): void {
  qeCurrentValueStr = jsonValueToEnvString(rawVal);
  qePathInputEl.value = jsonPath;
  qeValuePreviewEl.textContent = qeCurrentValueStr || '(empty string)';
  qeVarInputEl.value = suggestVarNameFromPath(jsonPath);
  qeAddRuleCbEl.checked = true;
  qeModalEl.style.display = 'flex';
  qeVarInputEl.focus();
  qeVarInputEl.select();
}

function closeQuickExtractModal(): void {
  qeModalEl.style.display = 'none';
  hideAutocomplete();
}

function saveQuickExtract(): void {
  const varName = qeVarInputEl.value.trim();
  const jsonPath = qePathInputEl.value.trim();
  if (!varName) {
    qeVarInputEl.focus();
    return;
  }

  const proj = getActiveProject();
  if (proj.environments.length === 0) {
    const defEnv: EnvironmentConfig = { id: uid(), name: 'Local', variables: [] };
    proj.environments.push(defEnv);
    proj.activeEnvId = defEnv.id;
  } else if (!proj.activeEnvId) {
    proj.activeEnvId = proj.environments[0].id;
  }

  const targetEnv = proj.environments.find((e) => e.id === proj.activeEnvId);
  if (targetEnv) {
    const existing = targetEnv.variables.find((v) => v.key.trim() === varName);
    if (existing) {
      existing.value = qeCurrentValueStr;
      existing.enabled = true;
    } else {
      const last = targetEnv.variables[targetEnv.variables.length - 1];
      if (last && !last.key.trim() && !last.value) {
        last.key = varName;
        last.value = qeCurrentValueStr;
        last.enabled = true;
      } else {
        targetEnv.variables.push({ key: varName, value: qeCurrentValueStr, enabled: true });
      }
    }
  }

  if (qeAddRuleCbEl.checked && jsonPath) {
    if (!currentDraft.extracts) {
      currentDraft.extracts = [];
    }
    const existingRule = currentDraft.extracts.find((r) => r.envVar.trim() === varName);
    if (existingRule) {
      existingRule.jsonPath = jsonPath;
      existingRule.enabled = true;
    } else {
      const lastRule = currentDraft.extracts[currentDraft.extracts.length - 1];
      if (lastRule && !lastRule.envVar.trim() && !lastRule.jsonPath.trim()) {
        lastRule.envVar = varName;
        lastRule.jsonPath = jsonPath;
        lastRule.enabled = true;
      } else {
        currentDraft.extracts.push({ envVar: varName, jsonPath, enabled: true });
      }
    }
    renderExtractTable(currentDraft.extracts);
    updateIndicators();
  }

  const activeTab = getActiveTab();
  const prevIdx = activeTab.extractedVars.findIndex((x) => x.envVar === varName);
  const item: ExtractedItem = { envVar: varName, jsonPath, value: qeCurrentValueStr };
  if (prevIdx >= 0) {
    activeTab.extractedVars[prevIdx] = item;
  } else {
    activeTab.extractedVars.push(item);
  }

  renderProjectAndEnvSelectors();
  refreshAllHighlights();
  renderResponse();
  void persistWorkspace();
  closeQuickExtractModal();
}

function createTreeActions(jsonPath: string, val: unknown): HTMLElement {
  const actions = document.createElement('span');
  actions.className = 'jt-actions';

  const envBtn = document.createElement('button');
  envBtn.className = 'jt-act-btn primary';
  envBtn.textContent = '+ Env';
  envBtn.title = `Extract ${jsonPath || '$'} to Env variable`;
  envBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openQuickExtractModal(jsonPath, val);
  });

  const pathBtn = document.createElement('button');
  pathBtn.className = 'jt-act-btn';
  pathBtn.textContent = 'Path';
  pathBtn.title = `Copy path: ${jsonPath || '$'}`;
  pathBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(jsonPath || '$');
    pathBtn.textContent = 'Copied!';
    setTimeout(() => {
      pathBtn.textContent = 'Path';
    }, 900);
  });

  actions.append(envBtn, pathBtn);
  return actions;
}

function createPrimitiveValueSpan(val: unknown): HTMLSpanElement {
  const span = document.createElement('span');
  if (typeof val === 'string') {
    span.className = 'json-str';
    span.textContent = JSON.stringify(val);
  } else if (typeof val === 'number') {
    span.className = 'json-num';
    span.textContent = String(val);
  } else if (typeof val === 'boolean') {
    span.className = 'json-bool';
    span.textContent = String(val);
  } else {
    span.className = 'json-null';
    span.textContent = 'null';
  }
  return span;
}

function renderJsonTreeNode(
  val: unknown,
  keyLabel: string | null,
  jsonPath: string,
  hasTrailingComma: boolean
): HTMLElement {
  const node = document.createElement('div');
  node.className = 'jt-node';

  const isArray = Array.isArray(val);
  const isObject = val !== null && typeof val === 'object' && !isArray;

  if (!isArray && !isObject) {
    const line = document.createElement('div');
    line.className = 'jt-line';

    const spacer = document.createElement('span');
    spacer.className = 'jt-spacer';

    const content = document.createElement('span');
    content.className = 'jt-content';
    if (keyLabel !== null) {
      const keySpan = document.createElement('span');
      keySpan.className = 'json-key';
      keySpan.textContent = `${JSON.stringify(keyLabel)}: `;
      content.appendChild(keySpan);
    }
    content.appendChild(createPrimitiveValueSpan(val));
    if (hasTrailingComma) {
      content.appendChild(document.createTextNode(','));
    }

    line.append(spacer, content);
    if (jsonPath) {
      line.appendChild(createTreeActions(jsonPath, val));
    }
    node.appendChild(line);
    return node;
  }

  const entries: [string | number, unknown][] = isArray
    ? (val as unknown[]).map((v, i) => [i, v])
    : Object.entries(val as Record<string, unknown>);
  const openChar = isArray ? '[' : '{';
  const closeChar = isArray ? ']' : '}';

  if (entries.length === 0) {
    const line = document.createElement('div');
    line.className = 'jt-line';
    const spacer = document.createElement('span');
    spacer.className = 'jt-spacer';
    const content = document.createElement('span');
    content.className = 'jt-content';
    if (keyLabel !== null) {
      const keySpan = document.createElement('span');
      keySpan.className = 'json-key';
      keySpan.textContent = `${JSON.stringify(keyLabel)}: `;
      content.appendChild(keySpan);
    }
    content.appendChild(document.createTextNode(`${openChar}${closeChar}${hasTrailingComma ? ',' : ''}`));
    line.append(spacer, content);
    if (jsonPath) {
      line.appendChild(createTreeActions(jsonPath, val));
    }
    node.appendChild(line);
    return node;
  }

  const headerLine = document.createElement('div');
  headerLine.className = 'jt-line';

  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'jt-toggle';
  toggleBtn.textContent = '▼';

  const content = document.createElement('span');
  content.className = 'jt-content';
  if (keyLabel !== null) {
    const keySpan = document.createElement('span');
    keySpan.className = 'json-key';
    keySpan.textContent = `${JSON.stringify(keyLabel)}: `;
    content.appendChild(keySpan);
  }
  content.appendChild(document.createTextNode(openChar));

  const collapsedBadge = document.createElement('span');
  collapsedBadge.className = 'jt-collapsed-badge';
  collapsedBadge.style.display = 'none';
  collapsedBadge.textContent = `${entries.length} ${isArray ? 'items' : 'keys'} ${closeChar}${hasTrailingComma ? ',' : ''}`;
  content.appendChild(collapsedBadge);

  headerLine.append(toggleBtn, content);
  if (jsonPath) {
    headerLine.appendChild(createTreeActions(jsonPath, val));
  }

  const childrenWrap = document.createElement('div');
  childrenWrap.className = 'jt-children';
  entries.forEach(([k, v], i) => {
    const childPath = buildChildJsonPath(jsonPath, k);
    const childLabel = isArray ? null : String(k);
    childrenWrap.appendChild(
      renderJsonTreeNode(v, childLabel, childPath, i < entries.length - 1)
    );
  });

  const footerLine = document.createElement('div');
  footerLine.className = 'jt-line';
  const footerSpacer = document.createElement('span');
  footerSpacer.className = 'jt-spacer';
  const footerText = document.createElement('span');
  footerText.textContent = `${closeChar}${hasTrailingComma ? ',' : ''}`;
  footerLine.append(footerSpacer, footerText);

  const setCollapsed = (collapsed: boolean) => {
    toggleBtn.textContent = collapsed ? '▶' : '▼';
    childrenWrap.style.display = collapsed ? 'none' : 'block';
    footerLine.style.display = collapsed ? 'none' : 'flex';
    collapsedBadge.style.display = collapsed ? 'inline' : 'none';
  };

  toggleBtn.addEventListener('click', () => {
    setCollapsed(childrenWrap.style.display !== 'none');
  });
  collapsedBadge.addEventListener('click', () => setCollapsed(false));

  node.append(headerLine, childrenWrap, footerLine);
  return node;
}

function renderJsonTree(rootVal: unknown, container: HTMLElement): void {
  container.innerHTML = '';
  container.appendChild(renderJsonTreeNode(rootVal, null, '', false));
}

function setAllTreeNodesCollapsed(collapsed: boolean): void {
  resJsonTreeEl.querySelectorAll<HTMLButtonElement>('.jt-toggle').forEach((btn) => {
    const isCurrentlyCollapsed = btn.textContent === '▶';
    if (isCurrentlyCollapsed !== collapsed) {
      btn.click();
    }
  });
}

function renderResponse(): void {
  const tab = getActiveTab();
  lastResponse = tab.response;

  btnSendEl.disabled = tab.isSending;
  btnSendEl.textContent = tab.isSending ? 'Sending...' : 'Send';

  resEmptyEl.style.display = 'none';
  resLoadingEl.style.display = 'none';
  resErrorEl.style.display = 'none';

  if (tab.isSending) {
    resMetaEl.style.display = 'none';
    resTabBodyEl.style.display = 'none';
    resTabHeadersEl.style.display = 'none';
    resTabExtractedEl.style.display = 'none';
    resTabScriptsEl.style.display = 'none';
    resTabRequestEl.style.display = 'none';
    resLoadingEl.style.display = 'flex';
    return;
  }

  if (tab.error) {
    resMetaEl.style.display = 'none';
    resTabBodyEl.style.display = 'none';
    resTabHeadersEl.style.display = 'none';
    resTabExtractedEl.style.display = 'none';
    resTabScriptsEl.style.display = 'none';
    if (activeResTab === 'request' && tab.sentRequest) {
      resErrorEl.style.display = 'none';
      resTabRequestEl.style.display = 'flex';
      renderSentRequestDetail(tab.sentRequest);
    } else {
      resTabRequestEl.style.display = 'none';
      resErrorEl.style.display = 'block';
      resErrorEl.textContent = tab.error;
    }
    return;
  }

  if (!lastResponse && tab.scriptSkipped) {
    resMetaEl.style.display = 'flex';
    resDepsBadgeEl.style.display = 'none';
    resExtractedEl.style.display = 'none';
    resStatusEl.textContent = 'SKIPPED';
    resStatusEl.className = 'status-badge status-3xx';
    resTimeEl.textContent = '0 ms';
    resSizeEl.textContent = '0 B';
    resHeadersCountEl.textContent = '';
    resExtractedCountEl.textContent = '';
    resTabBodyEl.style.display = 'none';
    resTabHeadersEl.style.display = 'none';
    resTabExtractedEl.style.display = 'none';
    resTabRequestEl.style.display = activeResTab === 'request' ? 'flex' : 'none';
    resTabScriptsEl.style.display = activeResTab === 'request' ? 'none' : 'flex';
    renderScriptResults(tab);
    renderSentRequestDetail(tab.sentRequest);
    return;
  }

  if (!lastResponse) {
    resMetaEl.style.display = 'none';
    resTabBodyEl.style.display = 'none';
    resTabHeadersEl.style.display = 'none';
    resTabExtractedEl.style.display = 'none';
    resTabScriptsEl.style.display = 'none';
    resTabRequestEl.style.display = 'none';
    resEmptyEl.style.display = 'flex';
    return;
  }

  resMetaEl.style.display = 'flex';
  if (tab.depsSummary) {
    resDepsBadgeEl.style.display = 'inline-block';
    resDepsBadgeEl.textContent = tab.depsSummary;
    resDepsBadgeEl.title = 'Prerequisite dependencies for this request';
  } else {
    resDepsBadgeEl.style.display = 'none';
  }
  if (tab.extractedVars.length > 0) {
    resExtractedEl.style.display = 'inline-block';
    resExtractedEl.textContent = `Extracted: ${tab.extractedVars.length}`;
    resExtractedEl.title = 'Click to view extracted variables';
  } else {
    resExtractedEl.style.display = 'none';
  }
  const s = lastResponse.status;
  resStatusEl.textContent = `${s} ${lastResponse.status_text}`.trim();
  resStatusEl.className =
    'status-badge ' +
    (s >= 200 && s < 300
      ? 'status-2xx'
      : s >= 300 && s < 400
      ? 'status-3xx'
      : s >= 400 && s < 500
      ? 'status-4xx'
      : 'status-5xx');
  resTimeEl.textContent = `${lastResponse.duration_ms} ms`;
  resSizeEl.textContent = formatBytes(lastResponse.size_bytes);
  resHeadersCountEl.textContent =
    lastResponse.headers.length > 0 ? `(${lastResponse.headers.length})` : '';
  resExtractedCountEl.textContent =
    tab.extractedVars.length > 0 ? `(${tab.extractedVars.length})` : '';

  resTabBodyEl.style.display = activeResTab === 'body' ? 'flex' : 'none';
  resTabHeadersEl.style.display = activeResTab === 'headers' ? 'flex' : 'none';
  resTabExtractedEl.style.display = activeResTab === 'extracted' ? 'flex' : 'none';
  resTabScriptsEl.style.display = activeResTab === 'scripts' ? 'flex' : 'none';
  resTabRequestEl.style.display = activeResTab === 'request' ? 'flex' : 'none';
  renderScriptResults(tab);
  renderSentRequestDetail(tab.sentRequest);

  resExtractedTbodyEl.innerHTML = '';
  if (tab.extractedVars.length === 0) {
    resExtractedEmptyEl.style.display = 'block';
    resExtractedTableEl.style.display = 'none';
  } else {
    resExtractedEmptyEl.style.display = 'none';
    resExtractedTableEl.style.display = 'table';
    tab.extractedVars.forEach((item) => {
      const tr = document.createElement('tr');
      const tdVar = document.createElement('td');
      tdVar.textContent = item.envVar;
      tdVar.style.color = '#fbbf24';
      const tdPath = document.createElement('td');
      tdPath.textContent = item.jsonPath;
      tdPath.style.color = 'var(--text-muted)';
      const tdVal = document.createElement('td');
      tdVal.textContent = item.value;
      tr.append(tdVar, tdPath, tdVal);
      resExtractedTbodyEl.appendChild(tr);
    });
  }

  btnViewPrettyEl.classList.toggle('active', resViewMode === 'pretty');
  btnViewRawEl.classList.toggle('active', resViewMode === 'raw');

  if (isDiffMode && pinnedResponseText !== null) {
    renderResponseDiff(pinnedResponseText, getFormattedResponseText());
    resDiffOutputEl.style.display = 'block';
    resJsonTreeEl.style.display = 'none';
    resBodyOutputEl.style.display = 'none';
    btnExpandAllEl.style.display = 'none';
    btnCollapseAllEl.style.display = 'none';
  } else {
    resDiffOutputEl.style.display = 'none';
    let renderedTree = false;
    if (resViewMode === 'pretty' && lastResponse.is_json) {
      try {
        const parsed = JSON.parse(lastResponse.body);
        if (lastResponse.size_bytes <= 300_000) {
          renderJsonTree(parsed, resJsonTreeEl);
          renderedTree = true;
        } else {
          const formatted = JSON.stringify(parsed, null, 2);
          resBodyOutputEl.innerHTML = highlightJson(formatted);
        }
      } catch {
        resBodyOutputEl.textContent = lastResponse.body;
      }
    } else {
      resBodyOutputEl.textContent = lastResponse.body || '(empty body)';
    }

    resJsonTreeEl.style.display = renderedTree ? 'block' : 'none';
    resBodyOutputEl.style.display = renderedTree ? 'none' : 'block';
    btnExpandAllEl.style.display = renderedTree ? 'inline-block' : 'none';
    btnCollapseAllEl.style.display = renderedTree ? 'inline-block' : 'none';
  }

  resHeadersTbodyEl.innerHTML = '';
  lastResponse.headers.forEach((h) => {
    const tr = document.createElement('tr');
    const tdKey = document.createElement('td');
    tdKey.textContent = h.key;
    const tdVal = document.createElement('td');
    tdVal.textContent = h.value;
    tr.append(tdKey, tdVal);
    resHeadersTbodyEl.appendChild(tr);
  });
}

function renderScriptResults(tab: OpenTab): void {
  const tests = tab.scriptTests || [];
  const logs = tab.scriptLogs || [];
  const totalCount = tests.length + logs.length;
  const failedCount = tests.filter((t) => !t.passed).length;

  resScriptsCountEl.textContent =
    tests.length > 0
      ? failedCount > 0
        ? `(${tests.length - failedCount}/${tests.length})`
        : `(${tests.length} ✓)`
      : logs.length > 0
        ? `(${logs.length})`
        : '';

  resTestsListEl.innerHTML = '';
  resConsoleListEl.innerHTML = '';

  if (totalCount === 0) {
    resScriptsEmptyEl.style.display = 'block';
    return;
  }
  resScriptsEmptyEl.style.display = 'none';

  tests.forEach((t) => {
    const row = document.createElement('div');
    row.className = 'res-test-row';
    const badge = document.createElement('span');
    badge.className = `res-test-badge ${t.passed ? 'pass' : 'fail'}`;
    badge.textContent = t.passed ? 'PASS' : 'FAIL';
    const info = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.textContent = t.name;
    info.appendChild(nameEl);
    if (!t.passed && t.error) {
      const errEl = document.createElement('div');
      errEl.className = 'res-test-error';
      errEl.textContent = t.error;
      info.appendChild(errEl);
    }
    row.append(badge, info);
    resTestsListEl.appendChild(row);
  });

  logs.forEach((l) => {
    const row = document.createElement('div');
    row.className = `res-console-row ${l.level}`;
    row.textContent = l.message;
    resConsoleListEl.appendChild(row);
  });
}

function buildSentRequestDetail(payload: ReturnType<typeof buildResolvedPayload>): SentRequestDetail {
  const enabledParams = (payload.params || []).filter((p) => p.enabled && p.key.trim());
  const qs = enabledParams
    .map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join('&');
  const fullUrl = qs
    ? `${payload.url}${payload.url.includes('?') ? '&' : '?'}${qs}`
    : payload.url;

  const headers: KeyValueRow[] = (payload.headers || []).filter((h) => h.enabled && h.key.trim());
  if (payload.auth.type === 'bearer' && !headers.some((h) => h.key.toLowerCase() === 'authorization')) {
    headers.push({ key: 'Authorization', value: `Bearer ${payload.auth.token}`, enabled: true });
  } else if (payload.auth.type === 'basic' && !headers.some((h) => h.key.toLowerCase() === 'authorization')) {
    const encoded = btoa(`${payload.auth.username}:${payload.auth.password}`);
    headers.push({ key: 'Authorization', value: `Basic ${encoded}`, enabled: true });
  }

  const b = payload.body as Record<string, any>;
  const bodyType = String(b.type || 'none');
  let bodyText = '';
  if (bodyType === 'json') {
    const raw = String(b.content || '');
    try {
      bodyText = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      bodyText = raw;
    }
  } else if (bodyType === 'raw') {
    bodyText = String(b.content || '');
  } else if (bodyType === 'urlencoded') {
    bodyText = (b.fields || [])
      .filter((f: KeyValueRow) => f.enabled && f.key.trim())
      .map((f: KeyValueRow) => `${f.key}=${f.value}`)
      .join('&');
  } else if (bodyType === 'multipart') {
    bodyText = (b.fields || [])
      .filter((f: any) => f.enabled && String(f.key || '').trim())
      .map((f: any) =>
        f.field_type === 'file' ? `${f.key}=<file: ${f.file_name || ''}>` : `${f.key}=${f.value}`
      )
      .join('\n');
  }

  return {
    method: payload.method,
    url: fullUrl,
    headers,
    bodyType,
    bodyText,
  };
}

function renderSentRequestDetail(detail?: SentRequestDetail): void {
  if (!detail) {
    resReqEmptyEl.style.display = 'block';
    resReqDetailEl.style.display = 'none';
    return;
  }
  resReqEmptyEl.style.display = 'none';
  resReqDetailEl.style.display = 'flex';
  resReqMethodEl.textContent = detail.method;
  resReqMethodEl.className = `method-badge method-${detail.method}`;
  resReqUrlEl.textContent = detail.url;

  resReqHeadersTbodyEl.innerHTML = '';
  if (detail.headers.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 2;
    td.textContent = '(none)';
    td.style.color = 'var(--text-muted)';
    tr.appendChild(td);
    resReqHeadersTbodyEl.appendChild(tr);
  } else {
    detail.headers.forEach((h) => {
      const tr = document.createElement('tr');
      const tdK = document.createElement('td');
      tdK.textContent = h.key;
      const tdV = document.createElement('td');
      tdV.textContent = h.value;
      tr.append(tdK, tdV);
      resReqHeadersTbodyEl.appendChild(tr);
    });
  }

  resReqBodyTypeEl.textContent = detail.bodyType;
  if (!detail.bodyText) {
    resReqBodyOutputEl.textContent = '(empty body)';
  } else if (detail.bodyType === 'json') {
    resReqBodyOutputEl.innerHTML = highlightJson(detail.bodyText);
  } else {
    resReqBodyOutputEl.textContent = detail.bodyText;
  }
}

function collectCurrentDraft(): RequestDraft {
  currentDraft.method = reqMethodEl.value as HttpMethod;
  currentDraft.url = reqUrlEl.value.trim();
  const sec = Number(reqTimeoutEl.value) || 30;
  currentDraft.timeout_ms = Math.max(1, Math.min(300, sec)) * 1000;
  currentDraft.updatedAt = Date.now();
  return structuredClone(currentDraft);
}

function buildResolvedPayload(draft: RequestDraft) {
  const envMap = getActiveEnvMap();
  const resolvedUrl = resolveTemplate(draft.url, envMap);
  const qIdx = resolvedUrl.indexOf('?');
  const baseUrl = qIdx === -1 ? resolvedUrl : resolvedUrl.slice(0, qIdx);

  let auth: AuthConfig = { type: 'none' };
  if (draft.auth.type === 'bearer') {
    auth = { type: 'bearer', token: resolveTemplate(draft.auth.token, envMap) };
  } else if (draft.auth.type === 'basic') {
    auth = {
      type: 'basic',
      username: resolveTemplate(draft.auth.username, envMap),
      password: resolveTemplate(draft.auth.password, envMap),
    };
  }

  let body: Record<string, unknown> = { type: 'none' };
  if (draft.body.type === 'json') {
    body = { type: 'json', content: resolveTemplate(draft.body.content, envMap) };
  } else if (draft.body.type === 'raw') {
    body = {
      type: 'raw',
      content: resolveTemplate(draft.body.content, envMap),
      content_type: resolveTemplate(draft.body.content_type, envMap),
    };
  } else if (draft.body.type === 'urlencoded') {
    body = { type: 'urlencoded', fields: resolveKvRows(draft.body.fields, envMap) };
  } else if (draft.body.type === 'multipart') {
    body = {
      type: 'multipart',
      fields: draft.body.fields.map((f) => ({
        key: resolveTemplate(f.key, envMap),
        value: f.fieldType === 'text' ? resolveTemplate(f.value, envMap) : '',
        field_type: f.fieldType,
        file_name: f.fileName || null,
        file_bytes: f.fieldType === 'file' ? multipartFileCache.get(f.id) || null : null,
        enabled: f.enabled,
      })),
    };
  }

  const proj = getActiveProject();
  return {
    method: draft.method,
    url: baseUrl,
    params: resolveKvRows(draft.params, envMap),
    headers: resolveKvRows(draft.headers, envMap),
    auth,
    body,
    timeout_ms: draft.timeout_ms,
    project_id: proj.id,
    use_cookies: Boolean(proj.useCookies),
    ignore_ssl: Boolean(proj.ignoreSsl),
  };
}

function hasAllExtractedVarsInEnv(depDraft: RequestDraft): boolean {
  const rules = (depDraft.extracts || []).filter(
    (r) => r.enabled && r.envVar.trim() && r.jsonPath.trim()
  );
  if (rules.length === 0) return false;
  const envMap = getActiveEnvMap();
  return rules.every((r) => {
    const val = envMap[r.envVar.trim()];
    return val !== undefined && val !== '';
  });
}

async function resolveAndRunDependencies(
  rootDraft: RequestDraft,
  proj: Project,
  options: {
    forceRun?: boolean;
    alreadyRanIds?: Set<string>;
    onProgress?: (msg: string) => void;
  } = {}
): Promise<string[]> {
  const visitedInRun = new Set<string>(options.alreadyRanIds || []);
  const visiting = new Set<string>([rootDraft.id]);
  const byId = new Map(proj.saved.map((s) => [s.id, s]));
  const summaryParts: string[] = [];

  async function runDepList(deps: RequestDependency[] | undefined): Promise<void> {
    if (!deps || deps.length === 0) return;
    for (const dep of deps) {
      const depDraft = byId.get(dep.requestId);
      if (!depDraft) {
        throw new Error(`Dependency request (${dep.requestId}) not found in Saved requests.`);
      }
      const depName = depDraft.name || depDraft.url || 'Untitled';
      if (visiting.has(depDraft.id)) {
        throw new Error(`Circular dependency detected involving "${depName}".`);
      }
      if (visitedInRun.has(depDraft.id)) {
        continue;
      }

      visiting.add(depDraft.id);
      await runDepList(depDraft.dependsOn);

      if (!options.forceRun && dep.onlyIfMissing && hasAllExtractedVarsInEnv(depDraft)) {
        visitedInRun.add(depDraft.id);
        visiting.delete(depDraft.id);
        summaryParts.push(`${depName} (cached)`);
        continue;
      }

      options.onProgress?.(`Dep: ${depName}...`);
      const depHistory: RequestDraft = { ...structuredClone(depDraft), id: uid() };
      proj.history = [depHistory, ...proj.history].slice(0, 50);

      const depEnv = createScriptEnvAdapter();
      const depPre = depDraft.preRequestScript
        ? runRequestScript(depDraft.preRequestScript, 'prerequest', depEnv.adapter)
        : null;
      depEnv.flush();
      if (depPre?.error) {
        visiting.delete(depDraft.id);
        throw new Error(`Dependency "${depName}" pre-request script failed: ${depPre.error}`);
      }
      if (depPre?.skipped) {
        visitedInRun.add(depDraft.id);
        visiting.delete(depDraft.id);
        summaryParts.push(`${depName} (skipped)`);
        continue;
      }

      const depPayload = buildResolvedPayload(depDraft);
      const depRes = await invoke<HttpResponsePayload>('send_http_request', { payload: depPayload });
      depHistory.lastStatus = depRes.status;
      depHistory.lastDurationMs = depRes.duration_ms;
      applyResponseExtractions(depDraft, depRes);
      if (depDraft.postResponseScript) {
        const depPostEnv = createScriptEnvAdapter();
        const depPost = runRequestScript(depDraft.postResponseScript, 'test', depPostEnv.adapter, depRes);
        depPostEnv.flush();
        if (depPost.error) {
          visiting.delete(depDraft.id);
          throw new Error(`Dependency "${depName}" post-response script failed: ${depPost.error}`);
        }
      }

      if (depRes.status >= 400) {
        visiting.delete(depDraft.id);
        throw new Error(`Dependency "${depName}" failed with HTTP ${depRes.status}.`);
      }

      visitedInRun.add(depDraft.id);
      options.alreadyRanIds?.add(depDraft.id);
      visiting.delete(depDraft.id);
      summaryParts.push(`${depName} (${depRes.duration_ms}ms)`);
    }
  }

  await runDepList(rootDraft.dependsOn);
  return summaryParts;
}

async function handleSendRequest(): Promise<void> {
  const sendingTab = getActiveTab();
  if (sendingTab.isSending) return;

  const draft = collectCurrentDraft();
  sendingTab.draft = draft;

  if (!draft.url) {
    sendingTab.response = null;
    sendingTab.error = 'Please enter a request URL.';
    sendingTab.depsSummary = undefined;
    renderResponse();
    reqUrlEl.focus();
    return;
  }

  sendingTab.isSending = true;
  sendingTab.error = null;
  sendingTab.scriptLogs = [];
  sendingTab.scriptTests = [];
  sendingTab.scriptSkipped = false;
  sendingTab.depsSummary = undefined;
  renderResponse();

  const proj = getActiveProject();

  try {
    const preEnv = createScriptEnvAdapter();
    const preResult = draft.preRequestScript
      ? runRequestScript(draft.preRequestScript, 'prerequest', preEnv.adapter)
      : null;
    preEnv.flush();
    if (preResult) {
      sendingTab.scriptLogs = [...preResult.logs];
      sendingTab.scriptTests = [...preResult.tests];
      if (preResult.skipped) {
        sendingTab.response = null;
        sendingTab.scriptSkipped = true;
        sendingTab.extractedVars = [];
        return;
      }
      if (preResult.error) {
        throw new Error(`Pre-request script error: ${preResult.error}`);
      }
    }

    let depParts: string[] = [];
    if ((draft.dependsOn || []).length > 0) {
      depParts = await resolveAndRunDependencies(draft, proj, {
        onProgress: (msg) => {
          btnSendEl.textContent = msg;
        },
      });
      btnSendEl.textContent = 'Sending...';
    }

    const historyEntry: RequestDraft = { ...structuredClone(draft), id: uid() };
    proj.history = [historyEntry, ...proj.history].slice(0, 50);
    renderSidebar();
    void persistWorkspace();

    let payload = buildResolvedPayload(draft);
    sendingTab.sentRequest = buildSentRequestDetail(payload);
    let res = await invoke<HttpResponsePayload>('send_http_request', { payload });
    historyEntry.lastStatus = res.status;
    historyEntry.lastDurationMs = res.duration_ms;

    if (res.status === 401 && draft.retryDepsOn401 && (draft.dependsOn || []).length > 0) {
      const refreshedParts = await resolveAndRunDependencies(draft, proj, {
        forceRun: true,
        onProgress: (msg) => {
          btnSendEl.textContent = `401 -> ${msg}`;
        },
      });
      btnSendEl.textContent = 'Retrying...';
      payload = buildResolvedPayload(draft);
      sendingTab.sentRequest = buildSentRequestDetail(payload);
      res = await invoke<HttpResponsePayload>('send_http_request', { payload });
      const retryHistory: RequestDraft = {
        ...structuredClone(draft),
        id: uid(),
        lastStatus: res.status,
        lastDurationMs: res.duration_ms,
      };
      proj.history = [retryHistory, ...proj.history].slice(0, 50);
      depParts = refreshedParts.map((p) => `${p} · 401 retry`);
    }

    sendingTab.response = res;
    sendingTab.error = null;
    sendingTab.extractedVars = applyResponseExtractions(draft, res);
    if (draft.postResponseScript) {
      const postEnv = createScriptEnvAdapter();
      const postResult = runRequestScript(draft.postResponseScript, 'test', postEnv.adapter, res);
      postEnv.flush();
      sendingTab.scriptLogs = [...(sendingTab.scriptLogs || []), ...postResult.logs];
      sendingTab.scriptTests = [...(sendingTab.scriptTests || []), ...postResult.tests];
      postResult.updatedVars.forEach((uv) => {
        sendingTab.extractedVars.push({
          envVar: uv.key,
          jsonPath: '(script)',
          value: uv.value,
        });
      });
    }
    sendingTab.depsSummary = depParts.length > 0 ? `Deps: ${depParts.join(', ')}` : undefined;
    renderSidebar();
    void persistWorkspace();
  } catch (err) {
    sendingTab.response = null;
    sendingTab.error = String(err);
    sendingTab.extractedVars = [];
    renderSidebar();
  } finally {
    sendingTab.isSending = false;
    if (getActiveTab().tabId === sendingTab.tabId) {
      renderResponse();
    }
  }
}

async function handleSaveRequest(): Promise<void> {
  const proj = getActiveProject();
  const draft = collectCurrentDraft();
  if (!draft.name) {
    const suggested = draft.url || 'Untitled Request';
    const inputName = await openPromptModal('Save Request', suggested, 'Request name...');
    if (!inputName) return;
    draft.name = inputName;
    currentDraft.name = inputName;
  }

  const existingIdx = proj.saved.findIndex((x) => x.id === draft.id);
  if (existingIdx >= 0) {
    proj.saved[existingIdx] = draft;
  } else {
    proj.saved.unshift(draft);
  }
  sidebarTab = 'saved';
  document.querySelectorAll('.sidebar-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-sidebar-tab') === 'saved');
  });
  renderSidebar();
  renderRequestTabs();
  await persistWorkspace();

  const orig = btnSaveEl.textContent;
  btnSaveEl.textContent = 'Saved!';
  setTimeout(() => {
    btnSaveEl.textContent = orig;
  }, 1000);
}

// Environment Manager Modal
const envProfilePillsEl = $<HTMLDivElement>('env-profile-pills');
const envProfileHintEl = $<HTMLDivElement>('env-profile-hint');
const btnAddProfileEl = $<HTMLButtonElement>('btn-add-profile');
const btnImportProfilesEl = $<HTMLButtonElement>('btn-import-profiles');
const btnCloneProfileEl = $<HTMLButtonElement>('btn-clone-profile');
const btnRenameProfileEl = $<HTMLButtonElement>('btn-rename-profile');
const btnDeleteProfileEl = $<HTMLButtonElement>('btn-delete-profile');

function getEditingEnvVarsList(env: EnvironmentConfig): KeyValueRow[] {
  if (editingProfileId && env.profiles) {
    const prof = env.profiles.find((p) => p.id === editingProfileId);
    if (prof) return prof.variables;
  }
  return env.variables;
}

function renderEnvProfileBar(currentEnv: EnvironmentConfig): void {
  const profiles = currentEnv.profiles || [];
  if (editingProfileId && !profiles.some((p) => p.id === editingProfileId)) {
    editingProfileId = null;
  }

  envProfilePillsEl.innerHTML = '';

  const basePill = document.createElement('button');
  basePill.className = `env-profile-pill${!editingProfileId ? ' active' : ''}`;
  basePill.textContent = 'Shared (Base)';
  basePill.addEventListener('click', () => {
    editingProfileId = null;
    renderEnvModal();
  });
  envProfilePillsEl.appendChild(basePill);

  profiles.forEach((prof) => {
    const pill = document.createElement('button');
    pill.className = `env-profile-pill${editingProfileId === prof.id ? ' active' : ''}`;
    pill.textContent = `👤 ${prof.name}`;
    pill.addEventListener('click', () => {
      editingProfileId = prof.id;
      currentEnv.activeProfileId = prof.id;
      renderEnvModal();
      renderProjectAndEnvSelectors();
      refreshAllHighlights();
      void persistWorkspace();
    });
    envProfilePillsEl.appendChild(pill);
  });

  const isProfile = Boolean(editingProfileId);
  btnCloneProfileEl.style.display = isProfile ? 'inline-block' : 'none';
  btnRenameProfileEl.style.display = isProfile ? 'inline-block' : 'none';
  btnDeleteProfileEl.style.display = isProfile ? 'inline-block' : 'none';
  envProfileHintEl.style.display = isProfile ? 'block' : 'none';
}

function renderEnvModal(): void {
  const proj = getActiveProject();
  envModalProjectNameEl.textContent = proj.name;

  if (editingEnvId && !proj.environments.some((e) => e.id === editingEnvId)) {
    editingEnvId = null;
  }
  if (!editingEnvId && proj.environments.length > 0) {
    editingEnvId = proj.activeEnvId || proj.environments[0].id;
  }

  envModalListEl.innerHTML = '';
  proj.environments.forEach((env) => {
    const item = document.createElement('div');
    item.className = `env-list-item${env.id === editingEnvId ? ' active' : ''}`;
    item.textContent = env.name || 'Unnamed';
    item.addEventListener('click', () => {
      editingEnvId = env.id;
      renderEnvModal();
    });
    envModalListEl.appendChild(item);
  });

  const currentEnv = proj.environments.find((e) => e.id === editingEnvId) || null;
  if (!currentEnv) {
    envEditorEmptyEl.style.display = 'block';
    envEditorBodyEl.style.display = 'none';
    return;
  }

  envEditorEmptyEl.style.display = 'none';
  envEditorBodyEl.style.display = 'flex';
  envNameInputEl.value = currentEnv.name;
  renderEnvProfileBar(currentEnv);
  const varsList = getEditingEnvVarsList(currentEnv);
  if (varsList.length === 0) {
    varsList.push({ key: '', value: '', enabled: true });
  }
  renderEnvVarsTable(varsList);
}

function renderEnvVarsTable(variables: KeyValueRow[]): void {
  envVarsTableEl.innerHTML = '';
  variables.forEach((row, idx) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'env-kv-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = row.enabled;
    cb.addEventListener('change', () => {
      row.enabled = cb.checked;
      void persistWorkspace();
    });

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.placeholder = 'Variable (e.g. base_url)';
    keyInput.value = row.key;
    keyInput.spellcheck = false;
    keyInput.addEventListener('input', () => {
      row.key = keyInput.value;
      void persistWorkspace();
    });

    const valInput = document.createElement('input');
    valInput.type = row.isSecret ? 'password' : 'text';
    valInput.placeholder = 'Value';
    valInput.value = row.value;
    valInput.spellcheck = false;
    valInput.addEventListener('input', () => {
      row.value = valInput.value;
      void persistWorkspace();
    });

    const secretBtn = document.createElement('button');
    secretBtn.type = 'button';
    secretBtn.className = `env-secret-btn${row.isSecret ? ' active' : ''}`;
    secretBtn.textContent = row.isSecret ? '🔒' : '🔓';
    secretBtn.title = row.isSecret
      ? 'Secret variable (masked & hidden on Export by default)'
      : 'Mark as Secret variable';
    secretBtn.addEventListener('click', () => {
      row.isSecret = !row.isSecret;
      valInput.type = row.isSecret ? 'password' : 'text';
      secretBtn.classList.toggle('active', Boolean(row.isSecret));
      secretBtn.textContent = row.isSecret ? '🔒' : '🔓';
      secretBtn.title = row.isSecret
        ? 'Secret variable (masked & hidden on Export by default)'
        : 'Mark as Secret variable';
      void persistWorkspace();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'kv-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove variable';
    delBtn.addEventListener('click', () => {
      variables.splice(idx, 1);
      if (variables.length === 0) {
        variables.push({ key: '', value: '', enabled: true });
      }
      renderEnvVarsTable(variables);
      void persistWorkspace();
    });

    rowEl.append(cb, keyInput, valInput, secretBtn, delBtn);
    envVarsTableEl.appendChild(rowEl);
  });
}

function openEnvModal(focusVarName?: string): void {
  const proj = getActiveProject();
  if (proj.environments.length === 0) {
    const defEnv: EnvironmentConfig = {
      id: uid(),
      name: 'Local',
      variables: [{ key: '', value: '', enabled: true }],
    };
    proj.environments.push(defEnv);
    proj.activeEnvId = defEnv.id;
  }
  editingEnvId = proj.activeEnvId || proj.environments[0].id;
  if (!proj.activeEnvId) {
    proj.activeEnvId = editingEnvId;
  }
  const activeEnvForModal = proj.environments.find((e) => e.id === editingEnvId);
  editingProfileId = activeEnvForModal?.activeProfileId || null;

  let focusIdx = -1;
  if (focusVarName && activeEnvForModal) {
    const activeProf =
      editingProfileId && activeEnvForModal.profiles
        ? activeEnvForModal.profiles.find((p) => p.id === editingProfileId) || null
        : null;
    const inProfIdx = activeProf
      ? activeProf.variables.findIndex((v) => v.key.trim() === focusVarName)
      : -1;
    const inBaseIdx = activeEnvForModal.variables.findIndex((v) => v.key.trim() === focusVarName);

    if (inProfIdx !== -1) {
      focusIdx = inProfIdx;
    } else if (inBaseIdx !== -1) {
      editingProfileId = null;
      focusIdx = inBaseIdx;
    } else {
      const targetList = activeProf ? activeProf.variables : activeEnvForModal.variables;
      const last = targetList[targetList.length - 1];
      if (last && !last.key && !last.value) {
        last.key = focusVarName;
        last.enabled = true;
        focusIdx = targetList.length - 1;
      } else {
        targetList.push({ key: focusVarName, value: '', enabled: true });
        focusIdx = targetList.length - 1;
      }
    }
  }

  renderEnvModal();
  envModalEl.style.display = 'flex';

  if (focusIdx >= 0) {
    const rows = envVarsTableEl.querySelectorAll<HTMLDivElement>('.env-kv-row');
    const targetRow = rows[focusIdx];
    if (targetRow) {
      targetRow.scrollIntoView({ block: 'center' });
      const inputs = targetRow.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="password"]');
      const valInput = inputs[1] || inputs[0];
      if (valInput) {
        valInput.focus();
        valInput.select();
      }
    }
  }
}

function refreshAllHighlights(): void {
  syncUrlHighlight();
  syncBodyHighlight();
  syncAuthHighlights();
  renderKvTable(paramsTableEl, currentDraft.params, onParamsChanged);
  renderKvTable(headersTableEl, currentDraft.headers, updateIndicators);
  if (currentDraft.body.type === 'urlencoded') {
    renderKvTable(urlencodedTableEl, currentDraft.body.fields, updateIndicators);
  }
}

function closeEnvModal(): void {
  envModalEl.style.display = 'none';
  renderProjectAndEnvSelectors();
  refreshAllHighlights();
  void persistWorkspace();
}

// Project & Env Event Bindings
projectSelectEl.addEventListener('change', async () => {
  syncCurrentDraftToTab();
  workspace.activeProjectId = projectSelectEl.value;
  const tab = getActiveTab();
  lastResponse = tab.response;
  loadDraftIntoUi(tab.draft);
  renderProjectAndEnvSelectors();
  renderRequestTabs();
  renderResponse();
  await persistWorkspace();
});

btnAddProjectEl.addEventListener('click', async () => {
  const name = await openPromptModal('New Project', '', 'e.g. Auth Service');
  if (!name) return;
  syncCurrentDraftToTab();
  const proj = createDefaultProject(name);
  workspace.projects.push(proj);
  workspace.activeProjectId = proj.id;
  const tab = getActiveTab();
  lastResponse = tab.response;
  loadDraftIntoUi(tab.draft);
  renderProjectAndEnvSelectors();
  renderRequestTabs();
  renderResponse();
  await persistWorkspace();
});

btnRenameProjectEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  const name = await openPromptModal('Rename Project', proj.name, 'Project name...');
  if (!name) return;
  proj.name = name;
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

btnDeleteProjectEl.addEventListener('click', async () => {
  if (workspace.projects.length <= 1) return;
  const proj = getActiveProject();
  const ok = await openConfirmModal(
    'Delete Project',
    `Delete project "${proj.name}" and all its ${proj.saved.length} saved requests? This cannot be undone.`,
    'Delete Project'
  );
  if (!ok) return;
  delete tabsByProject[proj.id];
  workspace.projects = workspace.projects.filter((p) => p.id !== proj.id);
  workspace.activeProjectId = workspace.projects[0].id;
  const tab = getActiveTab();
  lastResponse = tab.response;
  loadDraftIntoUi(tab.draft);
  renderProjectAndEnvSelectors();
  renderRequestTabs();
  renderResponse();
  await persistWorkspace();
});

envSelectEl.addEventListener('change', async () => {
  const proj = getActiveProject();
  proj.activeEnvId = envSelectEl.value || null;
  renderProjectAndEnvSelectors();
  refreshAllHighlights();
  await persistWorkspace();
});

profileSelectEl.addEventListener('change', async () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === proj.activeEnvId);
  if (!env) return;
  env.activeProfileId = profileSelectEl.value || null;
  refreshAllHighlights();
  await persistWorkspace();
});

btnManageEnvEl.addEventListener('click', () => openEnvModal());
$<HTMLButtonElement>('env-modal-close').addEventListener('click', closeEnvModal);
$<HTMLButtonElement>('env-modal-done').addEventListener('click', closeEnvModal);
envModalEl.addEventListener('click', (e) => {
  if (e.target === envModalEl) closeEnvModal();
});

$<HTMLButtonElement>('btn-add-env').addEventListener('click', async () => {
  const proj = getActiveProject();
  const newEnv: EnvironmentConfig = {
    id: uid(),
    name: `Env ${proj.environments.length + 1}`,
    variables: [{ key: '', value: '', enabled: true }],
  };
  proj.environments.push(newEnv);
  editingEnvId = newEnv.id;
  if (!proj.activeEnvId) {
    proj.activeEnvId = newEnv.id;
  }
  renderEnvModal();
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

envNameInputEl.addEventListener('input', () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env) return;
  env.name = envNameInputEl.value;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  void persistWorkspace();
});

$<HTMLButtonElement>('btn-delete-env').addEventListener('click', async () => {
  const proj = getActiveProject();
  if (!editingEnvId) return;
  proj.environments = proj.environments.filter((e) => e.id !== editingEnvId);
  if (proj.activeEnvId === editingEnvId) {
    proj.activeEnvId = proj.environments[0]?.id || null;
  }
  editingEnvId = proj.environments[0]?.id || null;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

$<HTMLButtonElement>('btn-add-env-var').addEventListener('click', () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env) return;
  getEditingEnvVarsList(env).push({ key: '', value: '', enabled: true });
  renderEnvModal();
});

btnAddProfileEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env) return;
  const name = await openPromptModal('New User Profile', '', 'e.g. Admin, Staff, Customer');
  if (!name) return;
  if (!env.profiles) env.profiles = [];

  const templateSource =
    (editingProfileId && env.profiles.find((p) => p.id === editingProfileId)) || env.profiles[0];
  const starterVars: KeyValueRow[] = templateSource
    ? templateSource.variables
        .filter((v) => v.key.trim() !== '')
        .map((v) => ({ key: v.key, value: '', enabled: true, isSecret: v.isSecret }))
    : [];
  if (starterVars.length === 0) {
    starterVars.push({ key: '', value: '', enabled: true });
  }

  const newProf: EnvProfile = {
    id: uid(),
    name,
    variables: starterVars,
  };
  env.profiles.push(newProf);
  env.activeProfileId = newProf.id;
  editingProfileId = newProf.id;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

const importProfilesModalEl = $<HTMLDivElement>('import-profiles-modal');
const importProfilesInputEl = $<HTMLTextAreaElement>('import-profiles-input');
const importProfilesErrorEl = $<HTMLDivElement>('import-profiles-error');

function splitDelimitedRow(line: string, delimiter: string): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map((s) => s.trim());
  }
  const out: string[] = [];
  let curr = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        curr += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(curr.trim());
      curr = '';
    } else {
      curr += ch;
    }
  }
  out.push(curr.trim());
  return out;
}

function parseBulkProfilesText(
  rawText: string
): Array<{ name: string; variables: KeyValueRow[] }> {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('Please paste CSV, Tab-separated rows, or JSON.');

  if (trimmed.startsWith('[')) {
    let arr: unknown;
    try {
      arr = JSON.parse(trimmed);
    } catch {
      throw new Error('Invalid JSON array.');
    }
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error('JSON must be a non-empty array of objects.');
    }
    return arr.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`Row ${idx + 1} is not an object.`);
      }
      const obj = item as Record<string, unknown>;
      const nameVal = obj.profile ?? obj.profile_name ?? obj.name;
      const name = String(nameVal || `user${idx + 1}`).trim();
      const variables: KeyValueRow[] = Object.entries(obj)
        .filter(([k]) => !['profile', 'profile_name', 'name'].includes(k.toLowerCase()))
        .map(([k, v]) => ({
          key: k.trim(),
          value: v === null || v === undefined ? '' : String(v),
          enabled: true,
        }))
        .filter((r) => r.key !== '');
      return { name, variables };
    });
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== '');
  if (lines.length < 2) {
    throw new Error('Need at least a header row and 1 data row.');
  }

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const headers = splitDelimitedRow(lines[0], delimiter);
  if (headers.length === 0) throw new Error('Missing header columns.');

  const nameColIdx = headers.findIndex((h) =>
    ['profile', 'profile_name', 'name'].includes(h.toLowerCase())
  );

  return lines.slice(1).map((line, idx) => {
    const cells = splitDelimitedRow(line, delimiter);
    const profName =
      nameColIdx !== -1 && cells[nameColIdx]
        ? cells[nameColIdx].trim()
        : `user${idx + 1}`;
    const variables: KeyValueRow[] = [];
    headers.forEach((h, cIdx) => {
      if (cIdx === nameColIdx) return;
      const key = h.trim();
      if (!key) return;
      variables.push({
        key,
        value: cells[cIdx] ?? '',
        enabled: true,
      });
    });
    return { name: profName, variables };
  });
}

function closeImportProfilesModal(): void {
  importProfilesModalEl.style.display = 'none';
}

btnImportProfilesEl.addEventListener('click', () => {
  importProfilesInputEl.value = '';
  importProfilesErrorEl.style.display = 'none';
  importProfilesModalEl.style.display = 'flex';
  importProfilesInputEl.focus();
});

$<HTMLButtonElement>('import-profiles-close').addEventListener('click', closeImportProfilesModal);
$<HTMLButtonElement>('import-profiles-cancel').addEventListener('click', closeImportProfilesModal);
importProfilesModalEl.addEventListener('click', (e) => {
  if (e.target === importProfilesModalEl) closeImportProfilesModal();
});

$<HTMLButtonElement>('import-profiles-apply').addEventListener('click', async () => {
  importProfilesErrorEl.style.display = 'none';
  try {
    const proj = getActiveProject();
    const env = proj.environments.find((e) => e.id === editingEnvId);
    if (!env) return;

    const entries = parseBulkProfilesText(importProfilesInputEl.value);
    if (!env.profiles) env.profiles = [];

    let firstAffectedId = '';
    entries.forEach((entry) => {
      const existing = env.profiles!.find(
        (p) => p.name.toLowerCase() === entry.name.toLowerCase()
      );
      if (existing) {
        entry.variables.forEach((v) => {
          const hit = existing.variables.find((ev) => ev.key.trim() === v.key);
          if (hit) {
            hit.value = v.value;
            hit.enabled = true;
          } else {
            existing.variables.push(v);
          }
        });
        if (!firstAffectedId) firstAffectedId = existing.id;
      } else {
        const created: EnvProfile = {
          id: uid(),
          name: entry.name,
          variables: entry.variables,
        };
        env.profiles!.push(created);
        if (!firstAffectedId) firstAffectedId = created.id;
      }
    });

    if (firstAffectedId) {
      env.activeProfileId = firstAffectedId;
      editingProfileId = firstAffectedId;
    }

    renderEnvModal();
    renderProjectAndEnvSelectors();
    refreshAllHighlights();
    await persistWorkspace();
    closeImportProfilesModal();
    showToast(`✓ Imported ${entries.length} user profile${entries.length === 1 ? '' : 's'}.`);
  } catch (err) {
    importProfilesErrorEl.style.display = 'block';
    importProfilesErrorEl.textContent = String(err);
  }
});

btnCloneProfileEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env || !editingProfileId || !env.profiles) return;
  const prof = env.profiles.find((p) => p.id === editingProfileId);
  if (!prof) return;
  const nextName = await openPromptModal('Clone Profile', `${prof.name} (copy)`, 'Profile name...');
  if (!nextName) return;
  const cloned: EnvProfile = {
    id: uid(),
    name: nextName,
    variables: structuredClone(prof.variables),
  };
  env.profiles.push(cloned);
  env.activeProfileId = cloned.id;
  editingProfileId = cloned.id;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  refreshAllHighlights();
  await persistWorkspace();
});

btnRenameProfileEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env || !editingProfileId || !env.profiles) return;
  const prof = env.profiles.find((p) => p.id === editingProfileId);
  if (!prof) return;
  const nextName = await openPromptModal('Rename Profile', prof.name, 'Profile name...');
  if (!nextName || nextName === prof.name) return;
  prof.name = nextName;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

btnDeleteProfileEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  const env = proj.environments.find((e) => e.id === editingEnvId);
  if (!env || !editingProfileId || !env.profiles) return;
  const prof = env.profiles.find((p) => p.id === editingProfileId);
  if (!prof) return;
  const ok = await openConfirmModal(
    'Delete Profile',
    `Delete user profile "${prof.name}" from "${env.name}"?`,
    'Delete Profile'
  );
  if (!ok) return;
  env.profiles = env.profiles.filter((p) => p.id !== prof.id);
  if (env.activeProfileId === prof.id) {
    env.activeProfileId = env.profiles[0]?.id || null;
  }
  editingProfileId = null;
  renderEnvModal();
  renderProjectAndEnvSelectors();
  refreshAllHighlights();
  await persistWorkspace();
});

// Request Event Bindings
reqMethodEl.addEventListener('change', () => {
  currentDraft.method = reqMethodEl.value as HttpMethod;
  updateMethodSelectClass();
  renderRequestTabs();
});

reqUrlEl.addEventListener('input', () => {
  currentDraft.url = reqUrlEl.value;
  syncUrlHighlight();
  syncUrlToParams();
  renderRequestTabs();
});

reqUrlEl.addEventListener('scroll', () => {
  urlHighlightEl.scrollLeft = reqUrlEl.scrollLeft;
});

reqUrlEl.addEventListener('paste', (e) => {
  const text = e.clipboardData?.getData('text') || '';
  if (isCurlCommand(text)) {
    e.preventDefault();
    try {
      const draft = parseCurlToDraft(text, uid, {
        filterBrowserHeaders: true,
        envMap: getActiveEnvMap(),
      });
      openDraftInTab(draft);
    } catch (err) {
      console.error('cURL paste parse failed:', err);
    }
    return;
  }

  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const replaced = replaceMatchingEnvVars(trimmed, getActiveEnvMap());
    if (replaced !== trimmed) {
      e.preventDefault();
      const start = reqUrlEl.selectionStart ?? reqUrlEl.value.length;
      const end = reqUrlEl.selectionEnd ?? reqUrlEl.value.length;
      reqUrlEl.value = reqUrlEl.value.slice(0, start) + replaced + reqUrlEl.value.slice(end);
      const nextPos = start + replaced.length;
      reqUrlEl.setSelectionRange(nextPos, nextPos);
      currentDraft.url = reqUrlEl.value;
      syncUrlHighlight();
      syncUrlToParams();
      renderRequestTabs();
    }
  }
});

reqUrlEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void handleSendRequest();
  }
});

btnSendEl.addEventListener('click', () => void handleSendRequest());
btnSaveEl.addEventListener('click', () => void handleSaveRequest());

btnNewEl.addEventListener('click', () => {
  createNewTab();
});

$<HTMLButtonElement>('btn-add-param').addEventListener('click', () => {
  currentDraft.params.push({ key: '', value: '', enabled: true });
  renderKvTable(paramsTableEl, currentDraft.params, onParamsChanged);
});

$<HTMLButtonElement>('btn-add-header').addEventListener('click', () => {
  currentDraft.headers.push({ key: '', value: '', enabled: true });
  renderKvTable(headersTableEl, currentDraft.headers, updateIndicators);
});

$<HTMLButtonElement>('btn-add-form').addEventListener('click', () => {
  if (currentDraft.body.type === 'urlencoded') {
    currentDraft.body.fields.push({ key: '', value: '', enabled: true });
    renderKvTable(urlencodedTableEl, currentDraft.body.fields, updateIndicators);
  }
});

$<HTMLButtonElement>('btn-add-multipart').addEventListener('click', () => {
  if (currentDraft.body.type === 'multipart') {
    currentDraft.body.fields.push({
      id: uid(),
      key: '',
      value: '',
      fieldType: 'text',
      enabled: true,
    });
    renderMultipartTable(currentDraft.body.fields);
  }
});

document.querySelectorAll<HTMLInputElement>('input[name="body-type"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    const val = radio.value as BodyConfig['type'];
    if (val === 'none') {
      currentDraft.body = { type: 'none' };
    } else if (val === 'json') {
      const prev = currentDraft.body.type === 'raw' ? currentDraft.body.content : '';
      currentDraft.body = { type: 'json', content: prev };
    } else if (val === 'raw') {
      const prev = currentDraft.body.type === 'json' ? currentDraft.body.content : '';
      currentDraft.body = {
        type: 'raw',
        content: prev,
        content_type: rawContentTypeEl.value || 'text/plain',
      };
    } else if (val === 'urlencoded') {
      currentDraft.body = {
        type: 'urlencoded',
        fields: [{ key: '', value: '', enabled: true }],
      };
    } else if (val === 'multipart') {
      currentDraft.body = {
        type: 'multipart',
        fields: [{ id: uid(), key: '', value: '', fieldType: 'text', enabled: true }],
      };
    }
    renderBodySection();
  });
});

bodyEditorEl.addEventListener('input', () => {
  if (currentDraft.body.type === 'json' || currentDraft.body.type === 'raw') {
    currentDraft.body.content = bodyEditorEl.value;
    syncBodyHighlight();
  }
});

bodyEditorEl.addEventListener('scroll', () => {
  bodyHighlightEl.scrollTop = bodyEditorEl.scrollTop;
  bodyHighlightEl.scrollLeft = bodyEditorEl.scrollLeft;
});

bodyEditorEl.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const start = bodyEditorEl.selectionStart;
    const end = bodyEditorEl.selectionEnd;
    bodyEditorEl.value =
      bodyEditorEl.value.slice(0, start) + '  ' + bodyEditorEl.value.slice(end);
    bodyEditorEl.selectionStart = bodyEditorEl.selectionEnd = start + 2;
    if (currentDraft.body.type === 'json' || currentDraft.body.type === 'raw') {
      currentDraft.body.content = bodyEditorEl.value;
      syncBodyHighlight();
    }
  }
});

rawContentTypeEl.addEventListener('input', () => {
  if (currentDraft.body.type === 'raw') {
    currentDraft.body.content_type = rawContentTypeEl.value;
  }
});

btnFormatJsonEl.addEventListener('click', () => {
  if (currentDraft.body.type !== 'json') return;
  try {
    const parsed = JSON.parse(bodyEditorEl.value);
    const formatted = JSON.stringify(parsed, null, 2);
    bodyEditorEl.value = formatted;
    currentDraft.body.content = formatted;
    syncBodyHighlight();
  } catch {
    // Ignore invalid JSON
  }
});

authTypeEl.addEventListener('change', () => {
  const val = authTypeEl.value as AuthConfig['type'];
  if (val === 'none') {
    currentDraft.auth = { type: 'none' };
  } else if (val === 'bearer') {
    currentDraft.auth = { type: 'bearer', token: authBearerTokenEl.value };
  } else if (val === 'basic') {
    currentDraft.auth = {
      type: 'basic',
      username: authBasicUserEl.value,
      password: authBasicPassEl.value,
    };
  }
  renderAuthSection();
});

authBearerTokenEl.addEventListener('input', () => {
  if (currentDraft.auth.type === 'bearer') {
    currentDraft.auth.token = authBearerTokenEl.value;
  }
  syncAuthHighlights();
});

authBearerTokenEl.addEventListener('scroll', () => {
  authBearerHighlightEl.scrollLeft = authBearerTokenEl.scrollLeft;
});

authBasicUserEl.addEventListener('input', () => {
  if (currentDraft.auth.type === 'basic') {
    currentDraft.auth.username = authBasicUserEl.value;
  }
  syncAuthHighlights();
});

authBasicUserEl.addEventListener('scroll', () => {
  authBasicUserHighlightEl.scrollLeft = authBasicUserEl.scrollLeft;
});

authBasicPassEl.addEventListener('input', () => {
  if (currentDraft.auth.type === 'basic') {
    currentDraft.auth.password = authBasicPassEl.value;
  }
  syncAuthHighlights();
});

$<HTMLButtonElement>('btn-add-extract').addEventListener('click', () => {
  if (!currentDraft.extracts) {
    currentDraft.extracts = [];
  }
  currentDraft.extracts.push({ envVar: '', jsonPath: '', enabled: true });
  renderExtractTable(currentDraft.extracts);
});

btnScriptPostEl.addEventListener('click', () => {
  activeScriptPhase = 'post';
  renderScriptsSection();
});

btnScriptPreEl.addEventListener('click', () => {
  activeScriptPhase = 'pre';
  renderScriptsSection();
});

scriptEditorEl.addEventListener('input', () => {
  if (activeScriptPhase === 'post') {
    currentDraft.postResponseScript = scriptEditorEl.value;
  } else {
    currentDraft.preRequestScript = scriptEditorEl.value;
  }
  syncScriptHighlight();
  updateIndicators();
});

scriptEditorEl.addEventListener('scroll', () => {
  scriptHighlightEl.scrollTop = scriptEditorEl.scrollTop;
  scriptHighlightEl.scrollLeft = scriptEditorEl.scrollLeft;
});

const SCRIPT_SNIPPETS: Record<string, { phase?: 'pre' | 'post'; code: string }> = {
  'env-set': {
    code: `const data = res.json();\nenv.set('myVar', data.id);`,
    phase: 'post',
  },
  'json-mutate': {
    code: `const data = res.json();\n// Modify data...\nenv.set('updatedJson', JSON.stringify(data));`,
    phase: 'post',
  },
  'skip-if': {
    code: `if (env.get('alreadyDone') === 'true') {\n  console.log('Skipping request');\n  skip();\n}`,
    phase: 'pre',
  },
  'test-200': {
    code: `test('Status is 200', () => {\n  expect(res.status).to.equal(200);\n});`,
    phase: 'post',
  },
};

document.querySelectorAll<HTMLButtonElement>('.script-snippet-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.getAttribute('data-snippet') || '';
    const snippet = SCRIPT_SNIPPETS[key];
    if (!snippet) return;
    if (snippet.phase && snippet.phase !== activeScriptPhase) {
      activeScriptPhase = snippet.phase;
      renderScriptsSection();
    }
    const cur = scriptEditorEl.value;
    const next = cur.trim() ? `${cur.trimEnd()}\n\n${snippet.code}` : snippet.code;
    scriptEditorEl.value = next;
    if (activeScriptPhase === 'post') {
      currentDraft.postResponseScript = next;
    } else {
      currentDraft.preRequestScript = next;
    }
    syncScriptHighlight();
    updateIndicators();
    scriptEditorEl.focus();
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-req-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeReqTab = btn.getAttribute('data-req-tab') as typeof activeReqTab;
    document.querySelectorAll('[data-req-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    (['params', 'headers', 'body', 'auth', 'extract', 'depends', 'scripts'] as const).forEach((t) => {
      $(`tab-${t}`).classList.toggle('active', t === activeReqTab);
    });
    if (activeReqTab === 'depends') {
      renderDependsSection();
    } else if (activeReqTab === 'scripts') {
      renderScriptsSection();
    }
  });
});

resExtractedEl.addEventListener('click', () => {
  activeResTab = 'extracted';
  document.querySelectorAll('[data-res-tab]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-res-tab') === 'extracted');
  });
  if (lastResponse) renderResponse();
});

document.querySelectorAll<HTMLButtonElement>('[data-res-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeResTab = btn.getAttribute('data-res-tab') as typeof activeResTab;
    document.querySelectorAll('[data-res-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    const tab = getActiveTab();
    if (lastResponse || tab.scriptSkipped || tab.sentRequest) renderResponse();
  });
});

btnCopySentUrlEl.addEventListener('click', () => {
  const detail = getActiveTab().sentRequest;
  if (!detail) return;
  void navigator.clipboard.writeText(detail.url);
  btnCopySentUrlEl.textContent = 'Copied!';
  setTimeout(() => (btnCopySentUrlEl.textContent = 'Copy URL'), 1200);
});

btnCopySentBodyEl.addEventListener('click', () => {
  const detail = getActiveTab().sentRequest;
  if (!detail) return;
  void navigator.clipboard.writeText(detail.bodyText);
  btnCopySentBodyEl.textContent = 'Copied!';
  setTimeout(() => (btnCopySentBodyEl.textContent = 'Copy Body'), 1200);
});

document.querySelectorAll<HTMLButtonElement>('[data-sidebar-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    sidebarTab = btn.getAttribute('data-sidebar-tab') as 'saved' | 'flows' | 'history';
    document.querySelectorAll('[data-sidebar-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    renderSidebar();
  });
});

sidebarSearchEl.addEventListener('input', () => renderSidebar());

btnAddFolderEl.addEventListener('click', async () => {
  const folderName = await openPromptModal('New Folder', '', 'e.g. Auth');
  if (!folderName) return;
  const proj = getActiveProject();
  if (!proj.folders) proj.folders = [];
  if (!proj.folders.includes(folderName)) {
    proj.folders.push(folderName);
  }
  renderSidebar();
  await persistWorkspace();
});

btnAddFlowEl.addEventListener('click', async () => {
  const flowName = await openPromptModal('New Run Flow', '', 'e.g. Checkout Flow');
  if (!flowName) return;
  const proj = getActiveProject();
  if (!proj.flows) proj.flows = [];
  const flow: RunFlow = { id: uid(), name: flowName, requestIds: [] };
  proj.flows.push(flow);
  renderSidebar();
  await persistWorkspace();
  openFlowRunner(flow.id);
});

sidebarListEl.addEventListener('dragover', (e) => {
  if (!draggingSavedId || sidebarTab !== 'saved') return;
  e.preventDefault();
  sidebarListEl.classList.add('drag-over-root');
});

sidebarListEl.addEventListener('dragleave', (e) => {
  if (e.target === sidebarListEl) {
    sidebarListEl.classList.remove('drag-over-root');
  }
});

sidebarListEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  sidebarListEl.classList.remove('drag-over-root');
  if (!draggingSavedId || sidebarTab !== 'saved') return;
  const proj = getActiveProject();
  const targetItem = proj.saved.find((x) => x.id === draggingSavedId);
  if (targetItem && targetItem.folder) {
    delete targetItem.folder;
    if (currentDraft.id === targetItem.id) {
      delete currentDraft.folder;
    }
    renderSidebar();
    await persistWorkspace();
  }
});

btnClearSidebarEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  proj.history = [];
  renderSidebar();
  renderRequestTabs();
  await persistWorkspace();
});

btnViewPrettyEl.addEventListener('click', () => {
  resViewMode = 'pretty';
  renderResponse();
});

btnViewRawEl.addEventListener('click', () => {
  resViewMode = 'raw';
  renderResponse();
});

btnExpandAllEl.addEventListener('click', () => setAllTreeNodesCollapsed(false));
btnCollapseAllEl.addEventListener('click', () => setAllTreeNodesCollapsed(true));

$<HTMLButtonElement>('qe-modal-close').addEventListener('click', closeQuickExtractModal);
$<HTMLButtonElement>('qe-modal-cancel').addEventListener('click', closeQuickExtractModal);
$<HTMLButtonElement>('qe-modal-save').addEventListener('click', saveQuickExtract);
qeVarInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !acState) {
    e.preventDefault();
    saveQuickExtract();
  } else if (e.key === 'Escape' && !acState) {
    e.preventDefault();
    closeQuickExtractModal();
  }
});
attachPlainEnvAutocomplete(qeVarInputEl);

let resSearchMatches: HTMLElement[] = [];
let resSearchIdx = -1;

function clearResponseSearchHighlights(): void {
  resSearchMatches = [];
  resSearchIdx = -1;
  resSearchCountEl.textContent = '0/0';
  resJsonTreeEl.querySelectorAll('.jt-line.search-hit, .jt-line.search-current').forEach((el) => {
    el.classList.remove('search-hit', 'search-current');
  });
}

function expandParentsOfTreeLine(lineEl: HTMLElement): void {
  let curr: HTMLElement | null = lineEl.parentElement;
  while (curr && curr !== resJsonTreeEl) {
    if (curr.classList.contains('jt-children') && curr.style.display === 'none') {
      const node = curr.parentElement;
      const toggle = node?.querySelector<HTMLButtonElement>(':scope > .jt-line > .jt-toggle');
      if (toggle && toggle.textContent === '▶') {
        toggle.click();
      }
    }
    curr = curr.parentElement;
  }
}

function focusSearchMatch(idx: number): void {
  if (resSearchMatches.length === 0) return;
  resSearchMatches.forEach((m) => m.classList.remove('current', 'search-current'));
  resSearchIdx = (idx + resSearchMatches.length) % resSearchMatches.length;
  const target = resSearchMatches[resSearchIdx];
  if (target.classList.contains('jt-line')) {
    expandParentsOfTreeLine(target);
    target.classList.add('search-current');
  } else {
    target.classList.add('current');
  }
  target.scrollIntoView({ block: 'center' });
  resSearchCountEl.textContent = `${resSearchIdx + 1}/${resSearchMatches.length}`;
}

function runResponseSearch(): void {
  const query = resSearchInputEl.value.trim();
  clearResponseSearchHighlights();

  if (resJsonTreeEl.style.display !== 'none') {
    if (!query) return;
    const qLower = query.toLowerCase();
    const lines = resJsonTreeEl.querySelectorAll<HTMLElement>('.jt-line');
    lines.forEach((line) => {
      const content = line.querySelector('.jt-content');
      if (content && (content.textContent || '').toLowerCase().includes(qLower)) {
        line.classList.add('search-hit');
        resSearchMatches.push(line);
      }
    });
    if (resSearchMatches.length > 0) {
      focusSearchMatch(0);
    }
    return;
  }

  // Fallback for <pre> view
  if (!lastResponse) return;
  let plain = lastResponse.body;
  if (resViewMode === 'pretty' && lastResponse.is_json) {
    try {
      plain = JSON.stringify(JSON.parse(lastResponse.body), null, 2);
    } catch {
      // keep raw
    }
  }
  if (!query) {
    if (resViewMode === 'pretty' && lastResponse.is_json) {
      resBodyOutputEl.innerHTML = highlightJson(plain);
    } else {
      resBodyOutputEl.textContent = plain || '(empty body)';
    }
    return;
  }

  const escaped = escapeHtml(plain);
  const escapedQ = escapeHtml(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escapedQ, 'gi');
  resBodyOutputEl.innerHTML = escaped.replace(re, (m) => `<mark class="search-mark">${m}</mark>`);
  resSearchMatches = Array.from(resBodyOutputEl.querySelectorAll<HTMLElement>('mark.search-mark'));
  if (resSearchMatches.length > 0) {
    focusSearchMatch(0);
  }
}

function openResponseSearch(): void {
  if (!lastResponse) return;
  if (activeResTab !== 'body') {
    activeResTab = 'body';
    document.querySelectorAll('[data-res-tab]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-res-tab') === 'body');
    });
    renderResponse();
  }
  resSearchBarEl.style.display = 'flex';
  resSearchInputEl.focus();
  resSearchInputEl.select();
  if (resSearchInputEl.value) {
    runResponseSearch();
  }
}

function closeResponseSearch(): void {
  resSearchBarEl.style.display = 'none';
  resSearchInputEl.value = '';
  runResponseSearch();
}

btnResFindEl.addEventListener('click', openResponseSearch);
$<HTMLButtonElement>('btn-res-search-close').addEventListener('click', closeResponseSearch);
$<HTMLButtonElement>('btn-res-next').addEventListener('click', () => focusSearchMatch(resSearchIdx + 1));
$<HTMLButtonElement>('btn-res-prev').addEventListener('click', () => focusSearchMatch(resSearchIdx - 1));
resSearchInputEl.addEventListener('input', runResponseSearch);
resSearchInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    focusSearchMatch(e.shiftKey ? resSearchIdx - 1 : resSearchIdx + 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeResponseSearch();
  }
});

let pinnedResponseText: string | null = null;
let isDiffMode = false;

function getFormattedResponseText(): string {
  if (!lastResponse) return '';
  if (lastResponse.is_json && resViewMode === 'pretty') {
    try {
      return JSON.stringify(JSON.parse(lastResponse.body), null, 2);
    } catch {
      return lastResponse.body;
    }
  }
  return lastResponse.body;
}

function renderResponseDiff(baseText: string, currText: string): void {
  const a = baseText.split('\n').slice(0, 1500);
  const b = currText.split('\n').slice(0, 1500);
  const m = a.length;
  const n = b.length;

  // Compute LCS DP table
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  resDiffOutputEl.innerHTML = '';
  let i = 0;
  let j = 0;
  const appendLine = (cls: string, prefix: string, text: string) => {
    const div = document.createElement('div');
    div.className = `diff-line ${cls}`;
    div.textContent = `${prefix} ${text}`;
    resDiffOutputEl.appendChild(div);
  };

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      appendLine('diff-same', ' ', a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      appendLine('diff-del', '-', a[i]);
      i++;
    } else {
      appendLine('diff-add', '+', b[j]);
      j++;
    }
  }
  while (i < m) {
    appendLine('diff-del', '-', a[i++]);
  }
  while (j < n) {
    appendLine('diff-add', '+', b[j++]);
  }
}

btnPinResEl.addEventListener('click', () => {
  if (pinnedResponseText !== null) {
    // Unpin
    pinnedResponseText = null;
    isDiffMode = false;
    btnPinResEl.textContent = 'Pin';
    btnPinResEl.title = 'Pin current response as baseline for Diff';
    btnPinResEl.classList.remove('btn-cookies-on');
    btnDiffResEl.style.display = 'none';
    btnDiffResEl.classList.remove('btn-cookies-on');
    renderResponse();
    return;
  }
  if (!lastResponse) return;
  pinnedResponseText = getFormattedResponseText();
  btnPinResEl.textContent = 'Pinned ×';
  btnPinResEl.title = 'Click to Unpin';
  btnPinResEl.classList.add('btn-cookies-on');
  btnDiffResEl.style.display = 'inline-block';
});

btnDiffResEl.addEventListener('click', () => {
  if (pinnedResponseText === null || !lastResponse) return;
  isDiffMode = !isDiffMode;
  btnDiffResEl.classList.toggle('btn-cookies-on', isDiffMode);
  renderResponse();
});

async function saveTextFileToDisk(
  defaultName: string,
  content: string,
  ext: string
): Promise<string | null> {
  const picker = (window as unknown as {
    showSaveFilePicker?: (opts: unknown) => Promise<{
      createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
    }>;
  }).showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const handle = await picker({
        suggestedName: defaultName,
        types: [{ description: ext.toUpperCase(), accept: { 'application/json': [`.${ext}`] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return defaultName;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return null;
    }
  }

  return await invoke<string>('save_response_file', {
    filename: defaultName,
    content,
  });
}

btnSaveResEl.addEventListener('click', async () => {
  if (!lastResponse) return;
  const text = getFormattedResponseText();
  const ext = lastResponse.is_json ? 'json' : 'txt';
  const defaultName = `response-${Date.now()}.${ext}`;
  try {
    const savedPath = await saveTextFileToDisk(defaultName, text, ext);
    if (!savedPath) return;
    btnSaveResEl.textContent = 'Saved!';
    btnSaveResEl.title = `Saved to: ${savedPath}`;
    setTimeout(() => {
      btnSaveResEl.textContent = 'Save';
    }, 1500);
  } catch (err) {
    console.error('Failed to save response file:', err);
  }
});

btnSslEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  proj.ignoreSsl = !proj.ignoreSsl;
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

function openExportProjectModal(): void {
  const proj = getActiveProject();
  exportProjNameEl.textContent = proj.name;
  exportIncludeEnvCbEl.checked = true;
  exportIncludeSecretsCbEl.checked = false;
  exportProjModalEl.style.display = 'flex';
}

function closeExportProjectModal(): void {
  exportProjModalEl.style.display = 'none';
}

btnExportProjectEl.addEventListener('click', openExportProjectModal);
$<HTMLButtonElement>('export-proj-close').addEventListener('click', closeExportProjectModal);
$<HTMLButtonElement>('export-proj-cancel').addEventListener('click', closeExportProjectModal);

$<HTMLButtonElement>('export-proj-confirm').addEventListener('click', async () => {
  const proj = getActiveProject();
  const includeNormal = exportIncludeEnvCbEl.checked;
  const includeSecrets = exportIncludeSecretsCbEl.checked;
  const exportedProj: Project = {
    id: proj.id,
    name: proj.name,
    environments: proj.environments.map((env) => ({
      id: env.id,
      name: env.name,
      variables: env.variables.map((v) => {
        const keep = v.isSecret ? includeSecrets : includeNormal;
        return {
          key: v.key,
          value: keep ? v.value : '',
          enabled: v.enabled,
          isSecret: v.isSecret,
        };
      }),
    })),
    activeEnvId: proj.activeEnvId,
    folders: proj.folders || [],
    collapsedFolders: [],
    useCookies: proj.useCookies,
    ignoreSsl: proj.ignoreSsl,
    saved: structuredClone(proj.saved),
    history: [],
  };

  const bundle = {
    format: 'litepost-project',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: exportedProj,
  };

  const slug = proj.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'project';
  const fileName = `${slug}.litepost.json`;
  try {
    const saved = await saveTextFileToDisk(fileName, JSON.stringify(bundle, null, 2), 'json');
    if (saved) {
      closeExportProjectModal();
    }
  } catch (err) {
    console.error('Failed to export project:', err);
  }
});

btnImportProjectEl.addEventListener('click', () => {
  importProjectFileEl.value = '';
  importProjectFileEl.click();
});

importProjectFileEl.addEventListener('change', async () => {
  const file = importProjectFileEl.files?.[0];
  if (!file) return;
  try {
    const raw = await file.text();
    const parsed = JSON.parse(raw) as { project?: Project } & Partial<Project>;
    const srcProj = parsed.project || (Array.isArray(parsed.saved) ? (parsed as Project) : null);
    if (!srcProj || !Array.isArray(srcProj.saved)) {
      throw new Error('Invalid .litepost.json project file.');
    }

    syncCurrentDraftToTab();
    const newEnvIdMap = new Map<string, string>();
    const importedEnvs: EnvironmentConfig[] = (srcProj.environments || []).map((e) => {
      const nid = uid();
      newEnvIdMap.set(e.id, nid);
      return {
        id: nid,
        name: e.name || 'Env',
        variables: Array.isArray(e.variables) ? e.variables : [],
      };
    });

    const newProj: Project = {
      id: uid(),
      name: srcProj.name || file.name.replace(/\.litepost\.json$|\.json$/i, ''),
      environments: importedEnvs,
      activeEnvId: srcProj.activeEnvId ? newEnvIdMap.get(srcProj.activeEnvId) || null : null,
      folders: Array.isArray(srcProj.folders) ? srcProj.folders : [],
      collapsedFolders: [],
      useCookies: Boolean(srcProj.useCookies),
      ignoreSsl: Boolean(srcProj.ignoreSsl),
      saved: srcProj.saved.map((r) => ({ ...structuredClone(r), id: uid() })),
      history: [],
    };

    workspace.projects.push(newProj);
    workspace.activeProjectId = newProj.id;
    const tab = getActiveTab();
    lastResponse = tab.response;
    loadDraftIntoUi(tab.draft);
    renderProjectAndEnvSelectors();
    renderRequestTabs();
    renderResponse();
    await persistWorkspace();
  } catch (err) {
    console.error('Failed to import project:', err);
  }
});

btnCookiesEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  proj.useCookies = !proj.useCookies;
  renderProjectAndEnvSelectors();
  await persistWorkspace();
});

btnCookiesEl.addEventListener('contextmenu', async (e) => {
  e.preventDefault();
  const proj = getActiveProject();
  await invoke('clear_project_cookies', { projectId: proj.id });
  const prev = btnCookiesEl.textContent;
  btnCookiesEl.textContent = 'Cookies Cleared';
  setTimeout(() => {
    btnCookiesEl.textContent = prev;
    renderProjectAndEnvSelectors();
  }, 1000);
});

btnCopyResEl.addEventListener('click', async () => {
  if (!lastResponse) return;
  let text = lastResponse.body;
  if (resViewMode === 'pretty' && lastResponse.is_json) {
    try {
      text = JSON.stringify(JSON.parse(lastResponse.body), null, 2);
    } catch {
      // fallback raw
    }
  }
  await navigator.clipboard.writeText(text);
  btnCopyResEl.textContent = 'Copied!';
  setTimeout(() => {
    btnCopyResEl.textContent = 'Copy';
  }, 1000);
});

$<HTMLButtonElement>('btn-try-sample').addEventListener('click', () => {
  const sample = createEmptyDraft();
  sample.name = 'Sample Todo';
  sample.url = 'https://jsonplaceholder.typicode.com/todos/1';
  openDraftInTab(sample);
  void handleSendRequest();
});

function openCurlModal(): void {
  curlInputEl.value = '';
  curlErrorEl.style.display = 'none';
  curlModalEl.style.display = 'flex';
  curlInputEl.focus();
}

function closeCurlModal(): void {
  curlModalEl.style.display = 'none';
}

function handleImportCurl(): void {
  try {
    const draft = parseCurlToDraft(curlInputEl.value, uid, {
      filterBrowserHeaders: curlFilterCbEl.checked,
      envMap: curlReplaceEnvCbEl.checked ? getActiveEnvMap() : undefined,
    });
    closeCurlModal();
    openDraftInTab(draft);
  } catch (err) {
    curlErrorEl.style.display = 'block';
    curlErrorEl.textContent = String(err);
  }
}

btnImportCurlEl.addEventListener('click', openCurlModal);
$<HTMLButtonElement>('curl-modal-close').addEventListener('click', closeCurlModal);
$<HTMLButtonElement>('curl-modal-cancel').addEventListener('click', closeCurlModal);
$<HTMLButtonElement>('curl-modal-import').addEventListener('click', handleImportCurl);

let activeCodeFormat: SnippetFormat = 'curl';

function buildSnippetDraft(resolveVars: boolean, maskSecrets: boolean): RequestDraft {
  const draft = collectCurrentDraft();
  if (!resolveVars) return draft;

  const rawEnvMap = getActiveEnvMap();
  const envMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawEnvMap)) {
    envMap[k] = maskSecrets && isEnvVarSecret(k) ? `<${k}>` : v;
  }
  draft.url = resolveTemplate(draft.url, envMap);
  draft.params = resolveKvRows(draft.params, envMap);
  draft.headers = resolveKvRows(draft.headers, envMap);
  if (draft.auth.type === 'bearer') {
    draft.auth = { type: 'bearer', token: resolveTemplate(draft.auth.token, envMap) };
  } else if (draft.auth.type === 'basic') {
    draft.auth = {
      type: 'basic',
      username: resolveTemplate(draft.auth.username, envMap),
      password: resolveTemplate(draft.auth.password, envMap),
    };
  }
  if (draft.body.type === 'json') {
    draft.body = { type: 'json', content: resolveTemplate(draft.body.content, envMap) };
  } else if (draft.body.type === 'raw') {
    draft.body = {
      type: 'raw',
      content: resolveTemplate(draft.body.content, envMap),
      content_type: resolveTemplate(draft.body.content_type, envMap),
    };
  } else if (draft.body.type === 'urlencoded') {
    draft.body = { type: 'urlencoded', fields: resolveKvRows(draft.body.fields, envMap) };
  } else if (draft.body.type === 'multipart') {
    draft.body = {
      type: 'multipart',
      fields: draft.body.fields.map((f) => ({
        ...f,
        key: resolveTemplate(f.key, envMap),
        value: f.fieldType === 'text' ? resolveTemplate(f.value, envMap) : f.value,
      })),
    };
  }
  return draft;
}

function renderCodeSnippetModal(): void {
  const draft = buildSnippetDraft(codeResolveCbEl.checked, codeMaskSecretsCbEl.checked);
  codeOutputEl.textContent = generateSnippet(draft, activeCodeFormat);
}

function openCodeModal(): void {
  renderCodeSnippetModal();
  codeModalEl.style.display = 'flex';
}

function closeCodeModal(): void {
  codeModalEl.style.display = 'none';
}

btnCodeSnippetEl.addEventListener('click', openCodeModal);
$<HTMLButtonElement>('code-modal-close').addEventListener('click', closeCodeModal);
$<HTMLButtonElement>('code-modal-done').addEventListener('click', closeCodeModal);
codeResolveCbEl.addEventListener('change', renderCodeSnippetModal);
codeMaskSecretsCbEl.addEventListener('change', renderCodeSnippetModal);
document.querySelectorAll<HTMLButtonElement>('[data-code-fmt]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeCodeFormat = btn.getAttribute('data-code-fmt') as SnippetFormat;
    document.querySelectorAll('[data-code-fmt]').forEach((b) => b.classList.toggle('active', b === btn));
    renderCodeSnippetModal();
  });
});
codeCopyBtnEl.addEventListener('click', async () => {
  await navigator.clipboard.writeText(codeOutputEl.textContent || '');
  codeCopyBtnEl.textContent = 'Copied!';
  setTimeout(() => {
    codeCopyBtnEl.textContent = 'Copy Code';
  }, 1000);
});

function applySplitLayout(horizontal: boolean): void {
  splitPanesEl.classList.toggle('horizontal', horizontal);
  btnToggleLayoutEl.textContent = horizontal ? '⬒' : '⬓';
  localStorage.setItem('litepost_layout', horizontal ? 'horizontal' : 'vertical');
}

btnToggleLayoutEl.addEventListener('click', () => {
  applySplitLayout(!splitPanesEl.classList.contains('horizontal'));
});

function openSwaggerModal(): void {
  swaggerUrlInputEl.value = '';
  swaggerJsonInputEl.value = '';
  swaggerErrorEl.style.display = 'none';
  swaggerModalEl.style.display = 'flex';
  swaggerUrlInputEl.focus();
}

function closeSwaggerModal(): void {
  swaggerModalEl.style.display = 'none';
}

btnImportSwaggerEl.addEventListener('click', openSwaggerModal);
$<HTMLButtonElement>('swagger-modal-close').addEventListener('click', closeSwaggerModal);
$<HTMLButtonElement>('swagger-modal-cancel').addEventListener('click', closeSwaggerModal);
swaggerModalEl.addEventListener('click', (e) => {
  if (e.target === swaggerModalEl) closeSwaggerModal();
});
curlModalEl.addEventListener('click', (e) => {
  if (e.target === curlModalEl) closeCurlModal();
});

$<HTMLButtonElement>('btn-pick-swagger-file').addEventListener('click', () => {
  swaggerFileInputEl.click();
});

swaggerFileInputEl.addEventListener('change', async () => {
  const file = swaggerFileInputEl.files?.[0];
  if (!file) return;
  swaggerJsonInputEl.value = await file.text();
  swaggerErrorEl.style.display = 'none';
});

btnFetchSwaggerEl.addEventListener('click', async () => {
  const url = swaggerUrlInputEl.value.trim();
  if (!url) {
    swaggerErrorEl.style.display = 'block';
    swaggerErrorEl.textContent = 'Please enter a Swagger / OpenAPI JSON URL.';
    return;
  }
  btnFetchSwaggerEl.disabled = true;
  btnFetchSwaggerEl.textContent = 'Fetching...';
  swaggerErrorEl.style.display = 'none';
  try {
    const res = await invoke<HttpResponsePayload>('send_http_request', {
      payload: {
        method: 'GET',
        url,
        params: [],
        headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
        auth: { type: 'none' },
        body: { type: 'none' },
        timeout_ms: 30_000,
      },
    });
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status} ${res.status_text}`);
    }
    swaggerJsonInputEl.value = res.body;
  } catch (err) {
    swaggerErrorEl.style.display = 'block';
    swaggerErrorEl.textContent = `Fetch failed: ${String(err)}`;
  } finally {
    btnFetchSwaggerEl.disabled = false;
    btnFetchSwaggerEl.textContent = 'Fetch';
  }
});

$<HTMLButtonElement>('swagger-modal-import').addEventListener('click', async () => {
  swaggerErrorEl.style.display = 'none';
  try {
    const parsed = parseOpenApiSpec(
      swaggerJsonInputEl.value,
      uid,
      swaggerUrlInputEl.value.trim() || undefined
    );
    if (parsed.requests.length === 0) {
      throw new Error('No endpoints found in this spec.');
    }

    if (swaggerNewProjectCbEl.checked) {
      syncCurrentDraftToTab();
      const envId = uid();
      const newProj: Project = {
        id: uid(),
        name: parsed.projectName,
        environments: [
          {
            id: envId,
            name: 'Default',
            variables: [
              { key: 'base_url', value: parsed.baseUrl || 'http://localhost:3000', enabled: true },
            ],
          },
        ],
        activeEnvId: envId,
        folders: parsed.folders,
        collapsedFolders: [],
        saved: parsed.requests,
        history: [],
      };
      workspace.projects.push(newProj);
      workspace.activeProjectId = newProj.id;
      const tab = getActiveTab();
      lastResponse = tab.response;
      loadDraftIntoUi(tab.draft);
      renderProjectAndEnvSelectors();
      renderRequestTabs();
      renderResponse();
    } else {
      const proj = getActiveProject();
      if (!proj.folders) proj.folders = [];
      parsed.folders.forEach((f) => {
        if (!proj.folders!.includes(f)) proj.folders!.push(f);
      });
      proj.saved = [...parsed.requests, ...proj.saved];
      if (parsed.baseUrl && proj.environments.length > 0) {
        const env =
          proj.environments.find((e) => e.id === proj.activeEnvId) || proj.environments[0];
        if (!env.variables.some((v) => v.key.trim() === 'base_url')) {
          env.variables.unshift({ key: 'base_url', value: parsed.baseUrl, enabled: true });
        }
      }
      renderSidebar();
      refreshAllHighlights();
    }

    await persistWorkspace();
    closeSwaggerModal();
  } catch (err) {
    swaggerErrorEl.style.display = 'block';
    swaggerErrorEl.textContent = String(err);
  }
});

function openPostmanModal(): void {
  postmanJsonInputEl.value = '';
  postmanErrorEl.style.display = 'none';
  postmanModalEl.style.display = 'flex';
  postmanJsonInputEl.focus();
}

function closePostmanModal(): void {
  postmanModalEl.style.display = 'none';
}

btnImportPostmanEl.addEventListener('click', openPostmanModal);
$<HTMLButtonElement>('postman-modal-close').addEventListener('click', closePostmanModal);
$<HTMLButtonElement>('postman-modal-cancel').addEventListener('click', closePostmanModal);
postmanModalEl.addEventListener('click', (e) => {
  if (e.target === postmanModalEl) closePostmanModal();
});

$<HTMLButtonElement>('btn-pick-postman-file').addEventListener('click', () => {
  postmanFileInputEl.value = '';
  postmanFileInputEl.click();
});

postmanFileInputEl.addEventListener('change', async () => {
  const file = postmanFileInputEl.files?.[0];
  if (!file) return;
  postmanJsonInputEl.value = await file.text();
  postmanErrorEl.style.display = 'none';
});

$<HTMLButtonElement>('postman-modal-import').addEventListener('click', async () => {
  postmanErrorEl.style.display = 'none';
  try {
    const parsed = parsePostmanJson(postmanJsonInputEl.value, uid);

    if (parsed.kind === 'environment') {
      const proj = getActiveProject();
      const existingEnv = proj.environments.find(
        (e) => e.name.toLowerCase() === parsed.envName.toLowerCase()
      );
      if (existingEnv) {
        parsed.variables.forEach((v) => {
          const hit = existingEnv.variables.find((ev) => ev.key.trim() === v.key.trim());
          if (hit) {
            hit.value = v.value;
            hit.enabled = v.enabled;
            if (v.isSecret) hit.isSecret = true;
          } else {
            existingEnv.variables.push(v);
          }
        });
        proj.activeEnvId = existingEnv.id;
      } else {
        const newEnv: EnvironmentConfig = {
          id: uid(),
          name: parsed.envName,
          variables: parsed.variables,
        };
        proj.environments.push(newEnv);
        proj.activeEnvId = newEnv.id;
      }
      renderProjectAndEnvSelectors();
      refreshAllHighlights();
      await persistWorkspace();
      closePostmanModal();
      return;
    }

    if (parsed.requests.length === 0 && parsed.folders.length === 0) {
      throw new Error('No requests found in this Postman Collection.');
    }

    if (postmanNewProjectCbEl.checked) {
      syncCurrentDraftToTab();
      const envId = uid();
      const newProj: Project = {
        id: uid(),
        name: parsed.projectName,
        environments: [
          {
            id: envId,
            name: 'Default',
            variables: parsed.variables,
          },
        ],
        activeEnvId: envId,
        folders: parsed.folders,
        collapsedFolders: [],
        saved: parsed.requests,
        history: [],
      };
      workspace.projects.push(newProj);
      workspace.activeProjectId = newProj.id;
      const tab = getActiveTab();
      lastResponse = tab.response;
      loadDraftIntoUi(tab.draft);
      renderProjectAndEnvSelectors();
      renderRequestTabs();
      renderResponse();
    } else {
      const proj = getActiveProject();
      if (!proj.folders) proj.folders = [];
      parsed.folders.forEach((f) => {
        if (!proj.folders!.includes(f)) proj.folders!.push(f);
      });
      proj.saved = [...parsed.requests, ...proj.saved];
      if (parsed.variables.length > 0) {
        if (proj.environments.length === 0) {
          const envId = uid();
          proj.environments.push({ id: envId, name: 'Default', variables: [] });
          proj.activeEnvId = envId;
        }
        const env =
          proj.environments.find((e) => e.id === proj.activeEnvId) || proj.environments[0];
        parsed.variables.forEach((v) => {
          if (!env.variables.some((ev) => ev.key.trim() === v.key.trim())) {
            env.variables.push(v);
          }
        });
      }
      renderSidebar();
      renderProjectAndEnvSelectors();
      refreshAllHighlights();
    }

    await persistWorkspace();
    closePostmanModal();
  } catch (err) {
    postmanErrorEl.style.display = 'block';
    postmanErrorEl.textContent = String(err);
  }
});

function hideSidebarContextMenu(): void {
  sbContextMenuEl.style.display = 'none';
}

document.addEventListener('click', () => hideSidebarContextMenu());

function openSidebarContextMenu(
  item: RequestDraft,
  proj: Project,
  clientX: number,
  clientY: number
): void {
  sbContextMenuEl.innerHTML = '';

  const addAction = (label: string, onClick: () => void, danger = false) => {
    const btn = document.createElement('div');
    btn.className = `ctx-item${danger ? ' danger' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      hideSidebarContextMenu();
      onClick();
    });
    sbContextMenuEl.appendChild(btn);
  };

  addAction('Duplicate', async () => {
    const copy: RequestDraft = {
      ...structuredClone(item),
      id: uid(),
      name: `${item.name || item.url || 'Request'} (copy)`,
      updatedAt: Date.now(),
    };
    proj.saved.unshift(copy);
    renderSidebar();
    openDraftInTab(copy);
    await persistWorkspace();
  });

  if (sidebarTab === 'saved') {
    addAction('Rename', async () => {
      const next = await openPromptModal(
        'Rename Request',
        item.name || item.url,
        'Request name...'
      );
      if (!next) return;
      item.name = next;
      if (currentDraft.id === item.id) {
        currentDraft.name = next;
      }
      const store = getProjectTabStore(proj.id);
      store.tabs.forEach((t) => {
        if (t.draft.id === item.id) t.draft.name = next;
      });
      renderSidebar();
      renderRequestTabs();
      await persistWorkspace();
    });

    const folderSet = new Set<string>(proj.folders || []);
    proj.saved.forEach((s) => {
      if (s.folder) folderSet.add(s.folder);
    });
    const folders = Array.from(folderSet).sort((a, b) => a.localeCompare(b));

    if (folders.length > 0 || item.folder) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      sbContextMenuEl.appendChild(sep);

      const lbl = document.createElement('div');
      lbl.className = 'ctx-sub-label';
      lbl.textContent = 'Move to Folder';
      sbContextMenuEl.appendChild(lbl);

      if (item.folder) {
        addAction('Root (No Folder)', async () => {
          delete item.folder;
          if (currentDraft.id === item.id) delete currentDraft.folder;
          renderSidebar();
          await persistWorkspace();
        });
      }

      folders.forEach((f) => {
        if (f === item.folder) return;
        addAction(`📁 ${f}`, async () => {
          item.folder = f;
          if (currentDraft.id === item.id) currentDraft.folder = f;
          renderSidebar();
          await persistWorkspace();
        });
      });
    }
  }

  const sep2 = document.createElement('div');
  sep2.className = 'ctx-sep';
  sbContextMenuEl.appendChild(sep2);

  addAction(
    'Delete',
    async () => {
      if (sidebarTab === 'saved') {
        proj.saved = proj.saved.filter((x) => x.id !== item.id);
      } else {
        proj.history = proj.history.filter((x) => x.id !== item.id);
      }
      renderSidebar();
      await persistWorkspace();
    },
    true
  );

  sbContextMenuEl.style.display = 'block';
  const rect = sbContextMenuEl.getBoundingClientRect();
  const left = Math.min(clientX, window.innerWidth - rect.width - 8);
  const top = Math.min(clientY, window.innerHeight - rect.height - 8);
  sbContextMenuEl.style.left = `${Math.max(6, left)}px`;
  sbContextMenuEl.style.top = `${Math.max(6, top)}px`;
}

// Command Palette (Ctrl+K / Cmd+K)
type CmdPaletteEntry =
  | { kind: 'request'; draft: RequestDraft }
  | { kind: 'action'; label: string; sub: string; tag: string; run: () => void };

let cmdFiltered: CmdPaletteEntry[] = [];
let cmdSelectedIdx = 0;

function buildCommandPaletteActions(): CmdPaletteEntry[] {
  const proj = getActiveProject();
  const actions: CmdPaletteEntry[] = [
    {
      kind: 'action',
      tag: 'ACTION',
      label: 'New Request Tab',
      sub: `${MOD_LABEL}N`,
      run: () => createNewTab(),
    },
    {
      kind: 'action',
      tag: 'ACTION',
      label: 'Copy Active Request as cURL',
      sub: 'Generate cURL from current tab',
      run: () => {
        const snippet = generateSnippet(collectCurrentDraft(), 'curl');
        void navigator.clipboard.writeText(snippet);
        showToast('✓ Copied active request as cURL.');
      },
    },
    {
      kind: 'action',
      tag: 'ACTION',
      label: 'Import cURL from Clipboard',
      sub: `${MOD_LABEL}Shift+V`,
      run: () => {
        void importCurlFromClipboardInteractive();
      },
    },
    {
      kind: 'action',
      tag: 'ACTION',
      label: 'Workspace Sync & OS Keychain',
      sub: 'Configure iCloud/Git sync folder & Keychain secrets',
      run: () => {
        void openSyncModal();
      },
    },
    {
      kind: 'action',
      tag: 'ACTION',
      label: 'Check for Updates',
      sub: `Current: v${appVersionStr}`,
      run: () => btnCheckUpdatesEl.click(),
    },
  ];

  proj.environments.forEach((env) => {
    actions.push({
      kind: 'action',
      tag: 'ENV',
      label: `Switch Environment: ${env.name}`,
      sub: env.id === proj.activeEnvId ? 'Currently active' : `${env.variables.length} variables`,
      run: () => {
        proj.activeEnvId = env.id;
        renderProjectAndEnvSelectors();
        refreshAllHighlights();
        void persistWorkspace();
        showToast(`Environment: ${env.name}`);
      },
    });
    if (env.id === proj.activeEnvId && env.profiles) {
      env.profiles.forEach((p) => {
        actions.push({
          kind: 'action',
          tag: 'PROFILE',
          label: `Switch Profile: ${p.name}`,
          sub: p.id === env.activeProfileId ? 'Currently active' : env.name,
          run: () => {
            env.activeProfileId = p.id;
            renderProjectAndEnvSelectors();
            refreshAllHighlights();
            void persistWorkspace();
            showToast(`Profile: ${p.name}`);
          },
        });
      });
    }
  });

  const folders = Array.from(
    new Set([...(proj.folders || []), ...proj.saved.map((s) => s.folder || '').filter(Boolean)])
  );
  folders.forEach((f) => {
    actions.push({
      kind: 'action',
      tag: 'RUN',
      label: `Run Folder: ${f}`,
      sub: 'Open Folder Runner',
      run: () => openFolderRunner(f),
    });
  });

  return actions;
}

function renderCommandPalette(): void {
  const proj = getActiveProject();
  const rawQ = cmdInputEl.value.trim();
  const isCommandMode = rawQ.startsWith('>');
  const q = (isCommandMode ? rawQ.slice(1) : rawQ).trim().toLowerCase();

  const actions = buildCommandPaletteActions();
  const matchedActions = q
    ? actions.filter(
        (a) =>
          a.kind === 'action' &&
          (a.label.toLowerCase().includes(q) ||
            a.sub.toLowerCase().includes(q) ||
            a.tag.toLowerCase().includes(q))
      )
    : isCommandMode
      ? actions
      : [];

  const matchedRequests: CmdPaletteEntry[] = isCommandMode
    ? []
    : (q
        ? proj.saved.filter(
            (item) =>
              (item.name || '').toLowerCase().includes(q) ||
              item.url.toLowerCase().includes(q) ||
              item.method.toLowerCase().includes(q) ||
              (item.folder || '').toLowerCase().includes(q)
          )
        : proj.saved.slice(0, 30)
      ).map((draft) => ({ kind: 'request', draft }));

  cmdFiltered = isCommandMode
    ? matchedActions
    : q
      ? [...matchedRequests, ...matchedActions]
      : [...matchedRequests, ...actions.slice(0, 4)];

  if (cmdSelectedIdx >= cmdFiltered.length) cmdSelectedIdx = 0;
  cmdListEl.innerHTML = '';

  if (cmdFiltered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-empty';
    empty.textContent = isCommandMode ? 'No matching commands.' : 'No matching saved requests or commands.';
    cmdListEl.appendChild(empty);
    return;
  }

  cmdFiltered.forEach((entry, idx) => {
    const row = document.createElement('div');
    row.className = `cmd-item${idx === cmdSelectedIdx ? ' active' : ''}`;

    if (entry.kind === 'request') {
      const item = entry.draft;
      const m = document.createElement('span');
      m.className = `method-tag method-${item.method}`;
      m.textContent = item.method;

      const info = document.createElement('div');
      info.className = 'sidebar-item-info';

      const t = document.createElement('div');
      t.className = 'sidebar-item-title';
      t.textContent = item.name || item.url || 'Untitled';

      const u = document.createElement('div');
      u.className = 'sidebar-item-url';
      u.textContent = item.url;

      info.append(t, u);
      row.append(m, info);

      if (item.folder) {
        const fTag = document.createElement('span');
        fTag.className = 'cmd-folder-tag';
        fTag.textContent = item.folder;
        row.appendChild(fTag);
      }

      row.addEventListener('click', () => {
        closeCommandPalette();
        openDraftInTab(item);
      });
    } else {
      const m = document.createElement('span');
      m.className = 'method-tag method-GET';
      m.textContent = entry.tag;

      const info = document.createElement('div');
      info.className = 'sidebar-item-info';

      const t = document.createElement('div');
      t.className = 'sidebar-item-title';
      t.textContent = entry.label;

      const u = document.createElement('div');
      u.className = 'sidebar-item-url';
      u.textContent = entry.sub;

      info.append(t, u);
      row.append(m, info);

      row.addEventListener('click', () => {
        closeCommandPalette();
        entry.run();
      });
    }
    cmdListEl.appendChild(row);
  });

  cmdListEl.querySelector('.cmd-item.active')?.scrollIntoView({ block: 'nearest' });
}

function openCommandPalette(): void {
  cmdInputEl.value = '';
  cmdSelectedIdx = 0;
  renderCommandPalette();
  cmdModalEl.style.display = 'flex';
  cmdInputEl.focus();
}

function closeCommandPalette(): void {
  cmdModalEl.style.display = 'none';
}

cmdInputEl.addEventListener('input', () => {
  cmdSelectedIdx = 0;
  renderCommandPalette();
});

cmdInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (cmdFiltered.length > 0) {
      cmdSelectedIdx = (cmdSelectedIdx + 1) % cmdFiltered.length;
      renderCommandPalette();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (cmdFiltered.length > 0) {
      cmdSelectedIdx = (cmdSelectedIdx - 1 + cmdFiltered.length) % cmdFiltered.length;
      renderCommandPalette();
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const target = cmdFiltered[cmdSelectedIdx];
    if (target) {
      closeCommandPalette();
      if (target.kind === 'request') {
        openDraftInTab(target.draft);
      } else {
        target.run();
      }
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeCommandPalette();
  }
});

cmdModalEl.addEventListener('click', (e) => {
  if (e.target === cmdModalEl) closeCommandPalette();
});

window.addEventListener('keydown', (e) => {
  if (
    promptModalEl.style.display !== 'none' ||
    envModalEl.style.display !== 'none' ||
    qeModalEl.style.display !== 'none' ||
    curlModalEl.style.display !== 'none' ||
    codeModalEl.style.display !== 'none' ||
    swaggerModalEl.style.display !== 'none' ||
    postmanModalEl.style.display !== 'none' ||
    cmdModalEl.style.display !== 'none' ||
    exportProjModalEl.style.display !== 'none' ||
    runnerModalEl.style.display !== 'none' ||
    replaceModalEl.style.display !== 'none' ||
    dedupeModalEl.style.display !== 'none' ||
    unsavedDiffModalEl.style.display !== 'none' ||
    importProfilesModalEl.style.display !== 'none' ||
    updateModalEl.style.display !== 'none' ||
    syncModalEl.style.display !== 'none'
  ) {
    if (e.key === 'Escape' && acState) {
      hideAutocomplete();
      return;
    }
    if (e.key === 'Escape' && updateModalEl.style.display !== 'none') {
      closeUpdateModal();
    } else if (e.key === 'Escape' && syncModalEl.style.display !== 'none') {
      closeSyncModal();
    } else if (e.key === 'Escape' && importProfilesModalEl.style.display !== 'none') {
      closeImportProfilesModal();
    } else if (e.key === 'Escape' && envModalEl.style.display !== 'none') {
      closeEnvModal();
    } else if (e.key === 'Escape' && qeModalEl.style.display !== 'none') {
      closeQuickExtractModal();
    } else if (e.key === 'Escape' && curlModalEl.style.display !== 'none') {
      closeCurlModal();
    } else if (e.key === 'Escape' && codeModalEl.style.display !== 'none') {
      closeCodeModal();
    } else if (e.key === 'Escape' && swaggerModalEl.style.display !== 'none') {
      closeSwaggerModal();
    } else if (e.key === 'Escape' && postmanModalEl.style.display !== 'none') {
      closePostmanModal();
    } else if (e.key === 'Escape' && cmdModalEl.style.display !== 'none') {
      closeCommandPalette();
    } else if (e.key === 'Escape' && exportProjModalEl.style.display !== 'none') {
      closeExportProjectModal();
    } else if (e.key === 'Escape' && runnerModalEl.style.display !== 'none') {
      closeRunnerModal();
    } else if (e.key === 'Escape' && replaceModalEl.style.display !== 'none') {
      closeReplaceModal();
    } else if (e.key === 'Escape' && dedupeModalEl.style.display !== 'none') {
      closeDedupeModal();
    } else if (e.key === 'Escape' && unsavedDiffModalEl.style.display !== 'none') {
      closeUnsavedDiffModal();
    }
    return;
  }
  if (isModKey(e) && e.key === 'Enter') {
    e.preventDefault();
    void handleSendRequest();
  } else if (isModKey(e) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void handleSaveRequest();
  } else if (isModKey(e) && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    createNewTab();
  } else if (isModKey(e) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCommandPalette();
  } else if (isModKey(e) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openResponseSearch();
  } else if (isModKey(e) && e.key.toLowerCase() === 'w') {
    e.preventDefault();
    closeTab(getActiveTab().tabId);
  } else if (isModKey(e) && e.shiftKey && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    void importCurlFromClipboardInteractive();
  } else if (isModKey(e) && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    const store = getProjectTabStore(getActiveProject().id);
    const idx = Number(e.key) - 1;
    if (store.tabs[idx]) {
      switchToTab(store.tabs[idx].tabId);
    }
  } else if (isModKey(e) && e.shiftKey && (e.key === '[' || e.key === ']')) {
    e.preventDefault();
    stepActiveTab(e.key === ']' ? 1 : -1);
  }
});

// Options Popover & Fast Tooltip
btnReqOptionsEl.addEventListener('click', (e) => {
  e.stopPropagation();
  const isOpen = optionsPopoverEl.style.display !== 'none';
  optionsPopoverEl.style.display = isOpen ? 'none' : 'flex';
});

optionsPopoverEl.addEventListener('click', (e) => {
  e.stopPropagation();
});

document.addEventListener('click', () => {
  optionsPopoverEl.style.display = 'none';
});

btnClearCookiesEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  await invoke('clear_project_cookies', { projectId: proj.id });
  btnClearCookiesEl.textContent = 'Cleared!';
  setTimeout(() => {
    btnClearCookiesEl.textContent = 'Clear';
  }, 1000);
});

let uiTipTimer: number | null = null;
let uiTipTarget: HTMLElement | null = null;

function hideUiTooltip(): void {
  if (uiTipTimer !== null) {
    window.clearTimeout(uiTipTimer);
    uiTipTimer = null;
  }
  uiTipTarget = null;
  uiTooltipEl.style.display = 'none';
}

document.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('[data-tip]') as HTMLElement | null;
  if (!target) return;
  if (target === uiTipTarget) return;
  hideUiTooltip();
  const text = target.getAttribute('data-tip');
  if (!text) return;
  uiTipTarget = target;
  uiTipTimer = window.setTimeout(() => {
    uiTooltipEl.textContent = text;
    uiTooltipEl.style.display = 'block';
    const rect = target.getBoundingClientRect();
    const tipRect = uiTooltipEl.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - tipRect.width / 2),
      window.innerWidth - tipRect.width - 8
    );
    const top =
      rect.bottom + tipRect.height + 10 > window.innerHeight
        ? rect.top - tipRect.height - 6
        : rect.bottom + 6;
    uiTooltipEl.style.left = `${left}px`;
    uiTooltipEl.style.top = `${Math.max(6, top)}px`;
  }, 150);
});

document.addEventListener('mouseout', (e) => {
  if (!uiTipTarget) return;
  const rel = e.relatedTarget as HTMLElement | null;
  if (!rel || !uiTipTarget.contains(rel)) {
    hideUiTooltip();
  }
});

document.addEventListener('mousedown', hideUiTooltip);

// Unsaved Changes Confirmation on Window Close
let isForceClosing = false;

interface DirtyTabInfo {
  proj: Project;
  tab: OpenTab;
  draft: RequestDraft;
}

function collectDirtyTabsAcrossProjects(): DirtyTabInfo[] {
  const dirty: DirtyTabInfo[] = [];
  const activeProj = getActiveProject();
  if (tabsByProject[activeProj.id]) {
    syncCurrentDraftToTab();
  }
  workspace.projects.forEach((proj) => {
    const store = tabsByProject[proj.id];
    if (!store) return;
    store.tabs.forEach((tab) => {
      if (isDraftDirty(tab.draft, proj)) {
        dirty.push({ proj, tab, draft: tab.draft });
      }
    });
  });
  return dirty;
}

let unsavedModalMode: 'app' | 'tab' | 'tabs' = 'app';
let unsavedClosingTabId: string | null = null;
let unsavedClosingTabIds: string[] = [];
let unsavedDirtyQueue: DirtyTabInfo[] = [];

function saveSingleTabDraft(proj: Project, tab: OpenTab, draft: RequestDraft): void {
  const savedCopy = structuredClone(draft);
  if (!savedCopy.name.trim()) {
    savedCopy.name = savedCopy.url.trim() || 'Untitled Request';
  }
  savedCopy.updatedAt = Date.now();
  const existingIdx = proj.saved.findIndex((s) => s.id === savedCopy.id);
  if (existingIdx >= 0) {
    proj.saved[existingIdx] = savedCopy;
  } else {
    proj.saved.unshift(savedCopy);
  }
  tab.draft = structuredClone(savedCopy);
  if (currentDraft.id === savedCopy.id) {
    currentDraft.name = savedCopy.name;
  }
}

function discardSingleTabDraft(proj: Project, tab: OpenTab): void {
  const saved = proj.saved.find((s) => s.id === tab.draft.id);
  const store = getProjectTabStore(proj.id);
  if (saved) {
    tab.draft = structuredClone(saved);
    if (proj.id === getActiveProject().id && store.activeTabId === tab.tabId) {
      loadDraftIntoUi(tab.draft);
    }
    return;
  }

  // Unsaved new tab
  if (store.tabs.length === 1) {
    const fresh = createEmptyDraft();
    store.tabs[0] = {
      tabId: uid(),
      draft: fresh,
      response: null,
      error: null,
      extractedVars: [],
      isSending: false,
    };
    store.activeTabId = store.tabs[0].tabId;
    if (proj.id === getActiveProject().id) {
      lastResponse = null;
      loadDraftIntoUi(fresh);
      renderResponse();
    }
  } else {
    const idx = store.tabs.findIndex((t) => t.tabId === tab.tabId);
    if (idx !== -1) {
      const wasActive = store.activeTabId === tab.tabId;
      store.tabs.splice(idx, 1);
      if (wasActive) {
        const nextTab = store.tabs[Math.min(idx, store.tabs.length - 1)];
        store.activeTabId = nextTab.tabId;
        if (proj.id === getActiveProject().id) {
          lastResponse = nextTab.response;
          loadDraftIntoUi(nextTab.draft);
          renderResponse();
        }
      }
    }
  }
}

function closeUnsavedModal(): void {
  unsavedModalEl.style.display = 'none';
  unsavedClosingTabId = null;
  unsavedDirtyQueue = [];
}

function renderUnsavedList(): void {
  unsavedListEl.innerHTML = '';
  const discardAllBtn = $<HTMLButtonElement>('unsaved-discard-all');
  const keepExitBtn = $<HTMLButtonElement>('unsaved-keep-exit');
  const saveAllBtn = $<HTMLButtonElement>('unsaved-save-all');
  discardAllBtn.textContent = unsavedModalMode === 'tab' ? 'Discard' : 'Discard All';
  saveAllBtn.textContent = unsavedModalMode === 'tab' ? 'Save' : 'Save All';
  keepExitBtn.style.display = unsavedModalMode === 'app' ? 'inline-block' : 'none';

  unsavedDirtyQueue.forEach((entry, idx) => {
    const { proj, tab, draft } = entry;
    const li = document.createElement('li');

    const m = document.createElement('span');
    m.className = `method-tag method-${draft.method}`;
    m.textContent = draft.method;

    const label = document.createElement('span');
    label.className = 'unsaved-row-label';
    const baseName = draft.name || draft.url || 'Untitled Request';
    const changed = getDraftChangedFields(draft, proj);
    const diffHint = changed.length > 0 ? ` [${changed.join(', ')}]` : '';
    label.textContent =
      unsavedModalMode === 'tab'
        ? `${baseName}${diffHint}`
        : `${baseName}${diffHint} (${proj.name})`;

    li.append(m, label);

    if (unsavedModalMode === 'app') {
      const actions = document.createElement('span');
      actions.className = 'unsaved-row-actions';

      const saveBtn = document.createElement('button');
      saveBtn.className = 'btn-secondary btn-xs';
      saveBtn.textContent = 'Save';
      saveBtn.addEventListener('click', async () => {
        saveSingleTabDraft(proj, tab, draft);
        unsavedDirtyQueue.splice(idx, 1);
        renderSidebar();
        renderRequestTabs();
        if (unsavedDirtyQueue.length === 0) {
          closeUnsavedModal();
          isForceClosing = true;
          await persistWorkspace();
          await getCurrentWindow().destroy();
        } else {
          renderUnsavedList();
        }
      });

      const discardBtn = document.createElement('button');
      discardBtn.className = 'btn-ghost btn-xs text-red';
      discardBtn.textContent = 'Discard';
      discardBtn.addEventListener('click', async () => {
        discardSingleTabDraft(proj, tab);
        unsavedDirtyQueue.splice(idx, 1);
        renderSidebar();
        renderRequestTabs();
        if (unsavedDirtyQueue.length === 0) {
          closeUnsavedModal();
          isForceClosing = true;
          await persistWorkspace();
          await getCurrentWindow().destroy();
        } else {
          renderUnsavedList();
        }
      });

      actions.append(saveBtn, discardBtn);
      li.appendChild(actions);
    }

    unsavedListEl.appendChild(li);
  });
}

function openUnsavedModal(
  dirtyItems: DirtyTabInfo[],
  mode: 'app' | 'tab' | 'tabs' = 'app',
  closingTabId: string | null = null
): void {
  unsavedModalMode = mode;
  unsavedClosingTabId = closingTabId;
  if (mode !== 'tabs') unsavedClosingTabIds = [];
  unsavedDirtyQueue = [...dirtyItems];
  renderUnsavedList();
  unsavedModalEl.style.display = 'flex';
}

$<HTMLButtonElement>('unsaved-close').addEventListener('click', closeUnsavedModal);
$<HTMLButtonElement>('unsaved-cancel').addEventListener('click', closeUnsavedModal);

$<HTMLButtonElement>('unsaved-keep-exit').addEventListener('click', async () => {
  closeUnsavedModal();
  isForceClosing = true;
  await persistWorkspace();
  await getCurrentWindow().destroy();
});

$<HTMLButtonElement>('unsaved-discard-all').addEventListener('click', async () => {
  if (unsavedModalMode === 'tab' && unsavedClosingTabId) {
    const closingId = unsavedClosingTabId;
    closeUnsavedModal();
    forceCloseTab(closingId);
    return;
  }
  if (unsavedModalMode === 'tabs') {
    const ids = [...unsavedClosingTabIds];
    unsavedClosingTabIds = [];
    closeUnsavedModal();
    ids.forEach((id) => forceCloseTab(id));
    return;
  }

  unsavedDirtyQueue.forEach(({ proj, tab }) => {
    discardSingleTabDraft(proj, tab);
  });
  closeUnsavedModal();
  isForceClosing = true;
  await persistWorkspace();
  await getCurrentWindow().destroy();
});

$<HTMLButtonElement>('unsaved-save-all').addEventListener('click', async () => {
  if (unsavedModalMode === 'tab' && unsavedClosingTabId) {
    const closingId = unsavedClosingTabId;
    const entry = unsavedDirtyQueue[0];
    if (entry) {
      saveSingleTabDraft(entry.proj, entry.tab, entry.draft);
    }
    closeUnsavedModal();
    renderSidebar();
    forceCloseTab(closingId);
    return;
  }
  if (unsavedModalMode === 'tabs') {
    const ids = [...unsavedClosingTabIds];
    unsavedClosingTabIds = [];
    unsavedDirtyQueue.forEach(({ proj, tab, draft }) => {
      saveSingleTabDraft(proj, tab, draft);
    });
    closeUnsavedModal();
    renderSidebar();
    ids.forEach((id) => forceCloseTab(id));
    return;
  }

  unsavedDirtyQueue.forEach(({ proj, tab, draft }) => {
    saveSingleTabDraft(proj, tab, draft);
  });
  closeUnsavedModal();
  isForceClosing = true;
  await persistWorkspace();
  await getCurrentWindow().destroy();
});

void getCurrentWindow().onCloseRequested(async (event) => {
  if (isForceClosing) return;
  const dirtyItems = collectDirtyTabsAcrossProjects();
  if (dirtyItems.length === 0) {
    isForceClosing = true;
    await persistWorkspace();
    return;
  }
  event.preventDefault();
  openUnsavedModal(dirtyItems);
});

// Folder Runner Modal
interface RunnerStep {
  draft: RequestDraft;
  enabled: boolean;
  status: 'pending' | 'running' | 'pass' | 'fail';
  statusCode?: number;
  durationMs?: number;
  sizeBytes?: number;
  responseBody?: string;
  isJson?: boolean;
  errorMsg?: string;
  extracted?: ExtractedItem[];
}

const runnerModalEl = $<HTMLDivElement>('runner-modal');
const runnerFolderNameEl = $<HTMLSpanElement>('runner-folder-name');
const runnerEnvNameEl = $<HTMLSpanElement>('runner-env-name');
const runnerDelayInputEl = $<HTMLInputElement>('runner-delay-input');
const runnerStopOnErrorEl = $<HTMLInputElement>('runner-stop-on-error');
const runnerSaveOrderBtnEl = $<HTMLButtonElement>('runner-save-order');
const runnerRunBtnEl = $<HTMLButtonElement>('runner-run-btn');
const runnerSummaryEl = $<HTMLDivElement>('runner-summary');
const runnerListEl = $<HTMLDivElement>('runner-list');
const runnerDetailTitleEl = $<HTMLSpanElement>('runner-detail-title');
const runnerOpenTabBtnEl = $<HTMLButtonElement>('runner-open-tab');
const runnerDetailBodyEl = $<HTMLPreElement>('runner-detail-body');
const runnerFlowAddBarEl = $<HTMLDivElement>('runner-flow-add-bar');
const runnerAddRequestSelectEl = $<HTMLSelectElement>('runner-add-request-select');
const runnerAddRequestBtnEl = $<HTMLButtonElement>('runner-add-request-btn');

let runnerMode: 'folder' | 'flow' = 'folder';
let runnerFolder = '';
let runnerFlowId = '';
let runnerSteps: RunnerStep[] = [];
let runnerSelectedIndex = -1;
let runnerDraggingIndex: number | null = null;
let runnerIsRunning = false;
let runnerAbort = false;

function getOrderedFolderItems(proj: Project, folderName: string): RequestDraft[] {
  const items = proj.saved.filter((item) => item.folder === folderName);
  const customOrder = proj.folderRunOrder?.[folderName];
  if (!customOrder || customOrder.length === 0) return items;

  const orderIndex = new Map<string, number>();
  customOrder.forEach((id, idx) => orderIndex.set(id, idx));

  return [...items].sort((a, b) => {
    const ia = orderIndex.get(a.id);
    const ib = orderIndex.get(b.id);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return 0;
  });
}

function renderRunnerSummary(totalMs?: number): void {
  const enabledCount = runnerSteps.filter((s) => s.enabled).length;
  const passed = runnerSteps.filter((s) => s.status === 'pass').length;
  const failed = runnerSteps.filter((s) => s.status === 'fail').length;
  const parts = [
    `Steps: ${enabledCount}/${runnerSteps.length} enabled`,
    `<span style="color:var(--success)">Passed: ${passed}</span>`,
    `<span style="color:${failed > 0 ? 'var(--danger)' : 'inherit'}">Failed: ${failed}</span>`,
  ];
  if (totalMs !== undefined) {
    parts.push(`Total Time: ${totalMs}ms`);
  }
  runnerSummaryEl.innerHTML = parts.join(' &nbsp;·&nbsp; ');
}

function renderRunnerDetail(): void {
  const step = runnerSteps[runnerSelectedIndex];
  if (!step) {
    runnerDetailTitleEl.textContent = 'Select a step to inspect response';
    runnerOpenTabBtnEl.style.display = 'none';
    runnerDetailBodyEl.textContent = 'Run the folder or click a completed step to view its response.';
    return;
  }

  const label = step.draft.name || step.draft.url || 'Untitled Request';
  runnerDetailTitleEl.textContent = `${step.draft.method} ${label}`;
  runnerOpenTabBtnEl.style.display = 'inline-flex';

  if (step.status === 'pending') {
    runnerDetailBodyEl.textContent = 'Step has not run yet.';
    return;
  }
  if (step.status === 'running') {
    runnerDetailBodyEl.textContent = 'Sending request...';
    return;
  }
  if (step.errorMsg) {
    runnerDetailBodyEl.textContent = `Error: ${step.errorMsg}`;
    return;
  }

  let prefixHtml = '';
  if (step.extracted && step.extracted.length > 0) {
    const varsText = step.extracted
      .map((ex) => `${ex.envVar} = ${ex.value}`)
      .join('\n');
    prefixHtml = `<div style="padding:8px 12px; margin-bottom:8px; border-bottom:1px solid var(--border); color:var(--accent); font-size:12px;">Extracted Variables:\n${escapeHtml(varsText)}</div>`;
  }

  const rawBody = step.responseBody || '(empty response)';
  if (step.isJson) {
    try {
      const formatted = JSON.stringify(JSON.parse(rawBody), null, 2);
      runnerDetailBodyEl.innerHTML = prefixHtml + highlightJson(formatted);
      return;
    } catch {
      // fall back to plain text
    }
  }
  runnerDetailBodyEl.innerHTML = prefixHtml + escapeHtml(rawBody);
}

function moveRunnerStep(index: number, delta: -1 | 1): void {
  const nextIndex = index + delta;
  if (nextIndex < 0 || nextIndex >= runnerSteps.length) return;
  const [moved] = runnerSteps.splice(index, 1);
  runnerSteps.splice(nextIndex, 0, moved);
  if (runnerSelectedIndex === index) runnerSelectedIndex = nextIndex;
  else if (runnerSelectedIndex === nextIndex) runnerSelectedIndex = index;
  renderRunnerList();
}

function renderRunnerList(): void {
  runnerListEl.innerHTML = '';
  if (runnerSteps.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'padding:24px; text-align:center; color:var(--text-muted); font-size:12px;';
    empty.textContent =
      runnerMode === 'flow'
        ? 'No steps yet. Pick a saved request above and click "+ Add Step".'
        : 'No saved requests in this folder.';
    runnerListEl.appendChild(empty);
    return;
  }

  runnerSteps.forEach((step, idx) => {
    const row = document.createElement('div');
    row.className = `runner-row${idx === runnerSelectedIndex ? ' selected' : ''}`;
    if (!runnerIsRunning) {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        runnerDraggingIndex = idx;
        e.dataTransfer?.setData('text/plain', String(idx));
      });
      row.addEventListener('dragend', () => {
        runnerDraggingIndex = null;
        runnerListEl
          .querySelectorAll('.drag-insert-before, .drag-insert-after')
          .forEach((el) => el.classList.remove('drag-insert-before', 'drag-insert-after'));
      });
      row.addEventListener('dragover', (e) => {
        if (runnerDraggingIndex === null || runnerDraggingIndex === idx) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const isBefore = e.clientY - rect.top < rect.height / 2;
        row.classList.toggle('drag-insert-before', isBefore);
        row.classList.toggle('drag-insert-after', !isBefore);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-insert-before', 'drag-insert-after');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const insertBefore = row.classList.contains('drag-insert-before');
        row.classList.remove('drag-insert-before', 'drag-insert-after');
        if (runnerDraggingIndex === null || runnerDraggingIndex === idx) return;
        const fromIdx = runnerDraggingIndex;
        runnerDraggingIndex = null;
        const selectedStep = runnerSteps[runnerSelectedIndex];
        const [moved] = runnerSteps.splice(fromIdx, 1);
        let targetIdx = fromIdx < idx ? idx - 1 : idx;
        if (!insertBefore) targetIdx += 1;
        targetIdx = Math.max(0, Math.min(runnerSteps.length, targetIdx));
        runnerSteps.splice(targetIdx, 0, moved);
        if (selectedStep) {
          runnerSelectedIndex = runnerSteps.indexOf(selectedStep);
        }
        renderRunnerList();
      });
    }
    row.addEventListener('click', () => {
      runnerSelectedIndex = idx;
      renderRunnerList();
      renderRunnerDetail();
    });

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = step.enabled;
    checkbox.disabled = runnerIsRunning;
    checkbox.addEventListener('click', (e) => e.stopPropagation());
    checkbox.addEventListener('change', () => {
      step.enabled = checkbox.checked;
      renderRunnerSummary();
    });

    const idxSpan = document.createElement('span');
    idxSpan.className = 'runner-idx';
    idxSpan.textContent = String(idx + 1);

    const methodSpan = document.createElement('span');
    methodSpan.className = `method-tag method-${step.draft.method}`;
    methodSpan.textContent = step.draft.method;

    const info = document.createElement('div');
    info.className = 'runner-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'runner-name';
    nameEl.textContent = step.draft.name || step.draft.url || 'Untitled Request';
    const urlEl = document.createElement('div');
    urlEl.className = 'runner-url';
    urlEl.textContent = step.draft.url || '(empty URL)';
    info.append(nameEl, urlEl);

    const orderBtns = document.createElement('div');
    orderBtns.style.cssText = 'display:flex; gap:2px; flex-shrink:0;';
    const upBtn = document.createElement('button');
    upBtn.className = 'btn-ghost btn-xs';
    upBtn.textContent = '↑';
    upBtn.disabled = runnerIsRunning || idx === 0;
    upBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moveRunnerStep(idx, -1);
    });
    const downBtn = document.createElement('button');
    downBtn.className = 'btn-ghost btn-xs';
    downBtn.textContent = '↓';
    downBtn.disabled = runnerIsRunning || idx === runnerSteps.length - 1;
    downBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moveRunnerStep(idx, 1);
    });
    orderBtns.append(upBtn, downBtn);
    if (runnerMode === 'flow') {
      const remBtn = document.createElement('button');
      remBtn.className = 'btn-ghost btn-xs text-red';
      remBtn.textContent = '×';
      remBtn.title = 'Remove step from flow';
      remBtn.disabled = runnerIsRunning;
      remBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        runnerSteps.splice(idx, 1);
        if (runnerSelectedIndex >= runnerSteps.length) {
          runnerSelectedIndex = runnerSteps.length - 1;
        }
        runnerRunBtnEl.disabled = runnerSteps.length === 0;
        renderRunnerList();
        renderRunnerSummary();
        renderRunnerDetail();
      });
      orderBtns.appendChild(remBtn);
    }

    const statusEl = document.createElement('span');
    statusEl.className = `runner-status ${step.status}`;
    if (step.status === 'pending') {
      statusEl.textContent = step.enabled ? 'Pending' : 'Skipped';
    } else if (step.status === 'running') {
      statusEl.textContent = 'Running...';
    } else if (step.status === 'pass') {
      statusEl.textContent = `✅ ${step.statusCode} · ${step.durationMs}ms`;
    } else {
      statusEl.textContent = step.statusCode ? `❌ ${step.statusCode} · ${step.durationMs}ms` : '❌ Error';
    }

    row.append(checkbox, idxSpan, methodSpan, info, orderBtns, statusEl);
    runnerListEl.appendChild(row);
  });
}

function populateFlowRequestSelect(proj: Project): void {
  runnerAddRequestSelectEl.innerHTML = '';
  if (proj.saved.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(No saved requests in project)';
    runnerAddRequestSelectEl.appendChild(opt);
    runnerAddRequestBtnEl.disabled = true;
    return;
  }
  runnerAddRequestBtnEl.disabled = false;
  proj.saved.forEach((req) => {
    const opt = document.createElement('option');
    opt.value = req.id;
    const prefix = req.folder ? `[${req.folder}] ` : '';
    opt.textContent = `${req.method} · ${prefix}${req.name || req.url || 'Untitled Request'}`;
    runnerAddRequestSelectEl.appendChild(opt);
  });
}

function openFolderRunner(folderName: string): void {
  const proj = getActiveProject();
  const activeEnv = proj.environments.find((e) => e.id === proj.activeEnvId);

  runnerMode = 'folder';
  runnerFolder = folderName;
  runnerFlowId = '';
  runnerIsRunning = false;
  runnerAbort = false;
  runnerSteps = getOrderedFolderItems(proj, folderName).map((draft) => ({
    draft,
    enabled: true,
    status: 'pending',
  }));
  runnerSelectedIndex = runnerSteps.length > 0 ? 0 : -1;

  runnerFlowAddBarEl.style.display = 'none';
  runnerFolderNameEl.textContent = `Runner: ${folderName}`;
  runnerEnvNameEl.textContent = activeEnv ? activeEnv.name : 'No Environment';
  runnerRunBtnEl.textContent = '▶ Run All';
  runnerRunBtnEl.disabled = runnerSteps.length === 0;
  runnerSaveOrderBtnEl.textContent = 'Save Order';
  runnerSaveOrderBtnEl.disabled = false;

  renderRunnerList();
  renderRunnerSummary();
  renderRunnerDetail();
  runnerModalEl.style.display = 'flex';
}

function openFlowRunner(flowId: string): void {
  const proj = getActiveProject();
  const flow = (proj.flows || []).find((f) => f.id === flowId);
  if (!flow) return;
  const activeEnv = proj.environments.find((e) => e.id === proj.activeEnvId);
  const byId = new Map(proj.saved.map((item) => [item.id, item]));

  runnerMode = 'flow';
  runnerFlowId = flowId;
  runnerFolder = '';
  runnerIsRunning = false;
  runnerAbort = false;
  runnerSteps = flow.requestIds
    .map((id) => byId.get(id))
    .filter((d): d is RequestDraft => Boolean(d))
    .map((draft) => ({
      draft,
      enabled: true,
      status: 'pending',
    }));
  runnerSelectedIndex = runnerSteps.length > 0 ? 0 : -1;

  populateFlowRequestSelect(proj);
  runnerFlowAddBarEl.style.display = 'flex';
  runnerFolderNameEl.textContent = `Flow: ${flow.name}`;
  runnerEnvNameEl.textContent = activeEnv ? activeEnv.name : 'No Environment';
  runnerRunBtnEl.textContent = '▶ Run All';
  runnerRunBtnEl.disabled = runnerSteps.length === 0;
  runnerSaveOrderBtnEl.textContent = 'Save Flow';
  runnerSaveOrderBtnEl.disabled = false;

  renderRunnerList();
  renderRunnerSummary();
  renderRunnerDetail();
  runnerModalEl.style.display = 'flex';
}

function closeRunnerModal(): void {
  if (runnerIsRunning) {
    runnerAbort = true;
  }
  runnerModalEl.style.display = 'none';
}

async function runFolderSequence(): Promise<void> {
  if (runnerIsRunning) {
    runnerAbort = true;
    runnerRunBtnEl.textContent = 'Stopping...';
    return;
  }

  runnerIsRunning = true;
  runnerAbort = false;
  runnerRunBtnEl.textContent = '⏹ Stop';
  runnerSaveOrderBtnEl.disabled = true;

  runnerSteps.forEach((s) => {
    s.status = 'pending';
    s.statusCode = undefined;
    s.durationMs = undefined;
    s.sizeBytes = undefined;
    s.responseBody = undefined;
    s.errorMsg = undefined;
    s.extracted = undefined;
  });
  renderRunnerList();
  renderRunnerSummary();
  renderRunnerDetail();

  const delayMs = Math.max(0, Number(runnerDelayInputEl.value) || 0);
  const stopOnError = runnerStopOnErrorEl.checked;
  const startedAt = performance.now();
  const proj = getActiveProject();
  const runnerExecutedIds = new Set<string>();

  for (let i = 0; i < runnerSteps.length; i++) {
    if (runnerAbort) break;
    const step = runnerSteps[i];
    if (!step.enabled) continue;

    step.status = 'running';
    runnerSelectedIndex = i;
    renderRunnerList();
    renderRunnerDetail();

    try {
      if ((step.draft.dependsOn || []).length > 0) {
        await resolveAndRunDependencies(step.draft, proj, {
          alreadyRanIds: runnerExecutedIds,
        });
      }
      const stepPreEnv = createScriptEnvAdapter();
      const stepPre = step.draft.preRequestScript
        ? runRequestScript(step.draft.preRequestScript, 'prerequest', stepPreEnv.adapter)
        : null;
      stepPreEnv.flush();
      if (stepPre?.skipped) {
        step.status = 'pass';
        step.responseBody = '(Skipped by pre-request script)';
        runnerExecutedIds.add(step.draft.id);
        renderRunnerList();
        renderRunnerSummary(Math.round(performance.now() - startedAt));
        if (runnerSelectedIndex === i) renderRunnerDetail();
        continue;
      }
      if (stepPre?.error) {
        throw new Error(`Pre-request script error: ${stepPre.error}`);
      }
      const payload = buildResolvedPayload(step.draft);
      const res = await invoke<HttpResponsePayload>('send_http_request', { payload });
      step.statusCode = res.status;
      step.durationMs = res.duration_ms;
      step.sizeBytes = res.size_bytes;
      step.responseBody = res.body;
      step.isJson = res.is_json;
      step.extracted = applyResponseExtractions(step.draft, res);
      if (step.draft.postResponseScript) {
        const stepPostEnv = createScriptEnvAdapter();
        const stepPost = runRequestScript(step.draft.postResponseScript, 'test', stepPostEnv.adapter, res);
        stepPostEnv.flush();
        stepPost.updatedVars.forEach((uv) => {
          step.extracted = step.extracted || [];
          step.extracted.push({ envVar: uv.key, jsonPath: '(script)', value: uv.value });
        });
        if (stepPost.error) {
          throw new Error(`Post-response script error: ${stepPost.error}`);
        }
      }
      step.status = res.status >= 200 && res.status < 400 ? 'pass' : 'fail';
      if (step.status === 'pass') {
        runnerExecutedIds.add(step.draft.id);
      }
    } catch (err) {
      step.status = 'fail';
      step.errorMsg = String(err);
    }

    renderRunnerList();
    renderRunnerSummary(Math.round(performance.now() - startedAt));
    if (runnerSelectedIndex === i) renderRunnerDetail();

    if (step.status === 'fail' && stopOnError) break;

    if (delayMs > 0 && i < runnerSteps.length - 1 && !runnerAbort) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  runnerIsRunning = false;
  runnerAbort = false;
  runnerRunBtnEl.textContent = '▶ Run All';
  runnerSaveOrderBtnEl.disabled = false;
  renderRunnerList();
  renderRunnerSummary(Math.round(performance.now() - startedAt));
  renderProjectAndEnvSelectors();
  await persistWorkspace();
}

$<HTMLButtonElement>('runner-close').addEventListener('click', closeRunnerModal);
$<HTMLButtonElement>('runner-done').addEventListener('click', closeRunnerModal);
runnerRunBtnEl.addEventListener('click', () => {
  void runFolderSequence();
});
runnerAddRequestBtnEl.addEventListener('click', () => {
  if (runnerIsRunning || runnerMode !== 'flow') return;
  const reqId = runnerAddRequestSelectEl.value;
  if (!reqId) return;
  const proj = getActiveProject();
  const draft = proj.saved.find((s) => s.id === reqId);
  if (!draft) return;
  runnerSteps.push({
    draft,
    enabled: true,
    status: 'pending',
  });
  runnerSelectedIndex = runnerSteps.length - 1;
  runnerRunBtnEl.disabled = false;
  renderRunnerList();
  renderRunnerSummary();
  renderRunnerDetail();
});

runnerSaveOrderBtnEl.addEventListener('click', async () => {
  const proj = getActiveProject();
  if (runnerMode === 'flow') {
    const flow = (proj.flows || []).find((f) => f.id === runnerFlowId);
    if (flow) {
      flow.requestIds = runnerSteps.map((s) => s.draft.id);
      renderSidebar();
    }
  } else {
    if (!proj.folderRunOrder) proj.folderRunOrder = {};
    proj.folderRunOrder[runnerFolder] = runnerSteps.map((s) => s.draft.id);
  }
  await persistWorkspace();
  const prevLabel = runnerMode === 'flow' ? 'Save Flow' : 'Save Order';
  runnerSaveOrderBtnEl.textContent = 'Saved ✓';
  setTimeout(() => {
    runnerSaveOrderBtnEl.textContent = prevLabel;
  }, 1500);
});
runnerOpenTabBtnEl.addEventListener('click', () => {
  const step = runnerSteps[runnerSelectedIndex];
  if (!step) return;
  closeRunnerModal();
  openDraftInTab(step.draft);
});

// Bulk Find & Replace Modal
const replaceModalEl = $<HTMLDivElement>('replace-modal');
const replaceScopeSelectEl = $<HTMLSelectElement>('replace-scope-select');
const replaceFindInputEl = $<HTMLInputElement>('replace-find-input');
const replaceWithInputEl = $<HTMLInputElement>('replace-with-input');
const replaceFieldUrlEl = $<HTMLInputElement>('replace-field-url');
const replaceFieldHeadersEl = $<HTMLInputElement>('replace-field-headers');
const replaceFieldParamsEl = $<HTMLInputElement>('replace-field-params');
const replaceFieldAuthEl = $<HTMLInputElement>('replace-field-auth');
const replaceFieldBodyEl = $<HTMLInputElement>('replace-field-body');
const replaceMatchCaseEl = $<HTMLInputElement>('replace-match-case');
const replaceRegexEl = $<HTMLInputElement>('replace-regex');
const replaceErrorEl = $<HTMLDivElement>('replace-error');
const replaceSummaryEl = $<HTMLDivElement>('replace-summary');
const replacePreviewListEl = $<HTMLDivElement>('replace-preview-list');
const replaceApplyBtnEl = $<HTMLButtonElement>('replace-apply-btn');

interface ReplaceChangeSnippet {
  field: string;
  before: string;
  after: string;
}

interface ReplaceCandidate {
  draft: RequestDraft;
  selected: boolean;
  changes: ReplaceChangeSnippet[];
  apply: () => void;
}

let replaceCandidates: ReplaceCandidate[] = [];

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildReplaceRegex(): RegExp | null {
  const findVal = replaceFindInputEl.value;
  if (!findVal) return null;
  const flags = replaceMatchCaseEl.checked ? 'g' : 'gi';
  const pattern = replaceRegexEl.checked ? findVal : escapeRegexLiteral(findVal);
  return new RegExp(pattern, flags);
}

function replaceTextWithRegex(
  input: string,
  regex: RegExp,
  replacement: string,
  useRegex: boolean
): { next: string; changed: boolean } {
  if (!input) return { next: input, changed: false };
  regex.lastIndex = 0;
  if (!regex.test(input)) return { next: input, changed: false };
  regex.lastIndex = 0;
  const next = useRegex
    ? input.replace(regex, replacement)
    : input.replace(regex, () => replacement);
  return { next, changed: next !== input };
}

function inspectDraftForReplace(
  draft: RequestDraft,
  regex: RegExp,
  replacement: string,
  useRegex: boolean
): ReplaceCandidate | null {
  const changes: ReplaceChangeSnippet[] = [];
  const mutators: Array<() => void> = [];

  if (replaceFieldUrlEl.checked) {
    const res = replaceTextWithRegex(draft.url, regex, replacement, useRegex);
    if (res.changed) {
      changes.push({ field: 'URL', before: draft.url, after: res.next });
      mutators.push(() => {
        draft.url = res.next;
      });
    }
  }

  if (replaceFieldHeadersEl.checked) {
    draft.headers.forEach((h) => {
      const kRes = replaceTextWithRegex(h.key, regex, replacement, useRegex);
      const vRes = replaceTextWithRegex(h.value, regex, replacement, useRegex);
      if (kRes.changed || vRes.changed) {
        changes.push({
          field: 'Header',
          before: `${h.key}: ${h.value}`,
          after: `${kRes.next}: ${vRes.next}`,
        });
        mutators.push(() => {
          h.key = kRes.next;
          h.value = vRes.next;
        });
      }
    });
  }

  if (replaceFieldParamsEl.checked) {
    draft.params.forEach((p) => {
      const kRes = replaceTextWithRegex(p.key, regex, replacement, useRegex);
      const vRes = replaceTextWithRegex(p.value, regex, replacement, useRegex);
      if (kRes.changed || vRes.changed) {
        changes.push({
          field: 'Param',
          before: `${p.key}=${p.value}`,
          after: `${kRes.next}=${vRes.next}`,
        });
        mutators.push(() => {
          p.key = kRes.next;
          p.value = vRes.next;
        });
      }
    });
  }

  if (replaceFieldAuthEl.checked) {
    if (draft.auth.type === 'bearer') {
      const tRes = replaceTextWithRegex(draft.auth.token, regex, replacement, useRegex);
      if (tRes.changed) {
        changes.push({ field: 'Auth (Bearer)', before: draft.auth.token, after: tRes.next });
        const authRef = draft.auth;
        mutators.push(() => {
          authRef.token = tRes.next;
        });
      }
    } else if (draft.auth.type === 'basic') {
      const uRes = replaceTextWithRegex(draft.auth.username, regex, replacement, useRegex);
      const pRes = replaceTextWithRegex(draft.auth.password, regex, replacement, useRegex);
      if (uRes.changed || pRes.changed) {
        changes.push({
          field: 'Auth (Basic)',
          before: `${draft.auth.username}:${draft.auth.password}`,
          after: `${uRes.next}:${pRes.next}`,
        });
        const authRef = draft.auth;
        mutators.push(() => {
          authRef.username = uRes.next;
          authRef.password = pRes.next;
        });
      }
    }
  }

  if (replaceFieldBodyEl.checked) {
    if (draft.body.type === 'json' || draft.body.type === 'raw') {
      const bRes = replaceTextWithRegex(draft.body.content, regex, replacement, useRegex);
      if (bRes.changed) {
        changes.push({
          field: `Body (${draft.body.type})`,
          before: draft.body.content.slice(0, 160),
          after: bRes.next.slice(0, 160),
        });
        const bodyRef = draft.body;
        mutators.push(() => {
          bodyRef.content = bRes.next;
        });
      }
    } else if (draft.body.type === 'urlencoded') {
      draft.body.fields.forEach((f) => {
        const kRes = replaceTextWithRegex(f.key, regex, replacement, useRegex);
        const vRes = replaceTextWithRegex(f.value, regex, replacement, useRegex);
        if (kRes.changed || vRes.changed) {
          changes.push({
            field: 'Body (Form)',
            before: `${f.key}=${f.value}`,
            after: `${kRes.next}=${vRes.next}`,
          });
          mutators.push(() => {
            f.key = kRes.next;
            f.value = vRes.next;
          });
        }
      });
    } else if (draft.body.type === 'multipart') {
      draft.body.fields.forEach((f) => {
        const kRes = replaceTextWithRegex(f.key, regex, replacement, useRegex);
        const vRes = replaceTextWithRegex(f.value, regex, replacement, useRegex);
        if (kRes.changed || vRes.changed) {
          changes.push({
            field: 'Body (Multipart)',
            before: `${f.key}=${f.value}`,
            after: `${kRes.next}=${vRes.next}`,
          });
          mutators.push(() => {
            f.key = kRes.next;
            f.value = vRes.next;
          });
        }
      });
    }
  }

  if (changes.length === 0) return null;
  return {
    draft,
    selected: true,
    changes,
    apply: () => {
      mutators.forEach((fn) => fn());
      draft.updatedAt = Date.now();
    },
  };
}

function updateReplacePreview(): void {
  replaceErrorEl.style.display = 'none';
  replacePreviewListEl.innerHTML = '';
  replaceCandidates = [];

  let regex: RegExp | null = null;
  try {
    regex = buildReplaceRegex();
  } catch (err) {
    replaceErrorEl.style.display = 'block';
    replaceErrorEl.textContent = `Invalid Regex: ${String(err)}`;
    replaceSummaryEl.textContent = 'Fix regex to preview matches.';
    replaceApplyBtnEl.disabled = true;
    return;
  }

  if (!regex) {
    replaceSummaryEl.textContent = 'Enter text to preview matching requests.';
    replaceApplyBtnEl.disabled = true;
    return;
  }

  const proj = getActiveProject();
  const scope = replaceScopeSelectEl.value;
  const scopedItems =
    scope === '__all__'
      ? proj.saved
      : scope === '__root__'
      ? proj.saved.filter((item) => !item.folder)
      : proj.saved.filter((item) => item.folder === scope);

  const replacement = replaceWithInputEl.value;
  const useRegex = replaceRegexEl.checked;
  scopedItems.forEach((draft) => {
    const candidate = inspectDraftForReplace(draft, regex!, replacement, useRegex);
    if (candidate) replaceCandidates.push(candidate);
  });

  if (replaceCandidates.length === 0) {
    replaceSummaryEl.textContent = `0 matches across ${scopedItems.length} saved requests.`;
    replaceApplyBtnEl.disabled = true;
    return;
  }

  const renderSummaryCount = () => {
    const selectedCount = replaceCandidates.filter((c) => c.selected).length;
    const totalChanges = replaceCandidates
      .filter((c) => c.selected)
      .reduce((acc, c) => acc + c.changes.length, 0);
    replaceSummaryEl.textContent = `${selectedCount}/${replaceCandidates.length} requests selected (${totalChanges} field changes)`;
    replaceApplyBtnEl.disabled = selectedCount === 0;
  };

  replaceCandidates.forEach((candidate) => {
    const row = document.createElement('div');
    row.className = 'replace-preview-row';

    const head = document.createElement('label');
    head.className = 'replace-preview-head';
    head.style.cursor = 'pointer';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = candidate.selected;
    cb.addEventListener('change', () => {
      candidate.selected = cb.checked;
      renderSummaryCount();
    });

    const m = document.createElement('span');
    m.className = `method-tag method-${candidate.draft.method}`;
    m.textContent = candidate.draft.method;

    const title = document.createElement('span');
    title.style.fontWeight = '600';
    const folderPrefix = candidate.draft.folder ? `[${candidate.draft.folder}] ` : '';
    title.textContent = `${folderPrefix}${candidate.draft.name || candidate.draft.url || 'Untitled'}`;

    head.append(cb, m, title);
    row.appendChild(head);

    candidate.changes.forEach((ch) => {
      const oldEl = document.createElement('div');
      oldEl.className = 'replace-diff-line old';
      oldEl.textContent = `- [${ch.field}] ${ch.before}`;
      const newEl = document.createElement('div');
      newEl.className = 'replace-diff-line new';
      newEl.textContent = `+ [${ch.field}] ${ch.after}`;
      row.append(oldEl, newEl);
    });

    replacePreviewListEl.appendChild(row);
  });

  renderSummaryCount();
}

function openReplaceModal(initialFolder?: string): void {
  const proj = getActiveProject();
  const folderSet = new Set<string>(proj.folders || []);
  proj.saved.forEach((item) => {
    if (item.folder) folderSet.add(item.folder);
  });
  const sortedFolders = Array.from(folderSet).sort((a, b) => a.localeCompare(b));

  replaceScopeSelectEl.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = '__all__';
  allOpt.textContent = `All Saved (${proj.saved.length})`;
  replaceScopeSelectEl.appendChild(allOpt);

  const rootCount = proj.saved.filter((item) => !item.folder).length;
  if (rootCount > 0) {
    const rootOpt = document.createElement('option');
    rootOpt.value = '__root__';
    rootOpt.textContent = `Root (no folder) (${rootCount})`;
    replaceScopeSelectEl.appendChild(rootOpt);
  }

  sortedFolders.forEach((f) => {
    const count = proj.saved.filter((item) => item.folder === f).length;
    const opt = document.createElement('option');
    opt.value = f;
    opt.textContent = `${f} (${count})`;
    replaceScopeSelectEl.appendChild(opt);
  });

  if (initialFolder && sortedFolders.includes(initialFolder)) {
    replaceScopeSelectEl.value = initialFolder;
  } else {
    replaceScopeSelectEl.value = '__all__';
  }

  replaceModalEl.style.display = 'flex';
  updateReplacePreview();
  replaceFindInputEl.focus();
}

function closeReplaceModal(): void {
  replaceModalEl.style.display = 'none';
}

btnBulkReplaceEl.addEventListener('click', () => openReplaceModal());
$<HTMLButtonElement>('replace-modal-close').addEventListener('click', closeReplaceModal);
$<HTMLButtonElement>('replace-modal-cancel').addEventListener('click', closeReplaceModal);
replaceModalEl.addEventListener('click', (e) => {
  if (e.target === replaceModalEl) closeReplaceModal();
});

[
  replaceScopeSelectEl,
  replaceFieldUrlEl,
  replaceFieldHeadersEl,
  replaceFieldParamsEl,
  replaceFieldAuthEl,
  replaceFieldBodyEl,
  replaceMatchCaseEl,
  replaceRegexEl,
].forEach((el) => el.addEventListener('change', updateReplacePreview));

[replaceFindInputEl, replaceWithInputEl].forEach((el) =>
  el.addEventListener('input', updateReplacePreview)
);

let toastTimer: number | null = null;
function showToast(message: string, durationMs = 3000): void {
  const toastEl = $<HTMLDivElement>('ui-toast');
  toastEl.textContent = message;
  toastEl.style.display = 'block';
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toastEl.style.display = 'none';
    toastTimer = null;
  }, durationMs);
}

replaceApplyBtnEl.addEventListener('click', async () => {
  const selected = replaceCandidates.filter((c) => c.selected);
  if (selected.length === 0) return;

  const totalChanges = selected.reduce((acc, c) => acc + c.changes.length, 0);
  const ok = await openConfirmModal(
    'Confirm Bulk Replace',
    `Apply ${totalChanges} field replacement${totalChanges === 1 ? '' : 's'} across ${selected.length} request${selected.length === 1 ? '' : 's'}?`,
    'Replace Selected',
    'primary'
  );
  if (!ok) return;

  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const replacedById = new Map<string, RequestDraft>();

  selected.forEach((candidate) => {
    candidate.apply();
    replacedById.set(candidate.draft.id, candidate.draft);
  });

  store.tabs.forEach((tab) => {
    const updated = replacedById.get(tab.draft.id);
    if (updated) {
      tab.draft = structuredClone(updated);
    }
  });

  const activeTab = getActiveTab();
  if (replacedById.has(activeTab.draft.id)) {
    loadDraftIntoUi(activeTab.draft);
  }

  renderSidebar();
  renderRequestTabs();
  refreshAllHighlights();
  await persistWorkspace();
  closeReplaceModal();
  showToast(
    `✓ Replaced ${totalChanges} field${totalChanges === 1 ? '' : 's'} across ${selected.length} request${selected.length === 1 ? '' : 's'}.`
  );
});

// Find & Remove Duplicates Modal
const dedupeModalEl = $<HTMLDivElement>('dedupe-modal');
const dedupeModeSelectEl = $<HTMLSelectElement>('dedupe-mode-select');
const dedupeSameFolderCbEl = $<HTMLInputElement>('dedupe-same-folder-cb');
const dedupeAutoSelectBtnEl = $<HTMLButtonElement>('dedupe-auto-select-btn');
const dedupeSummaryEl = $<HTMLDivElement>('dedupe-summary');
const dedupeListEl = $<HTMLDivElement>('dedupe-list');
const dedupeDeleteBtnEl = $<HTMLButtonElement>('dedupe-delete-btn');

let dedupeGroups: Array<{ signature: string; items: RequestDraft[] }> = [];
let dedupeSelectedIds = new Set<string>();

function buildDuplicateSignature(item: RequestDraft): string {
  const parts = [item.method, item.url.trim()];
  if (dedupeSameFolderCbEl.checked) {
    parts.push(`folder:${item.folder || ''}`);
  }
  if (dedupeModeSelectEl.value === 'method-url-body') {
    parts.push(`body:${JSON.stringify(item.body)}`);
  }
  return parts.join('|');
}

function updateDedupeSummary(): void {
  const totalDupes = dedupeGroups.reduce((acc, g) => acc + g.items.length - 1, 0);
  if (dedupeGroups.length === 0) {
    dedupeSummaryEl.textContent = 'No duplicate requests found in this project.';
  } else {
    dedupeSummaryEl.textContent = `Found ${dedupeGroups.length} duplicate group${dedupeGroups.length === 1 ? '' : 's'} (${totalDupes} extra cop${totalDupes === 1 ? 'y' : 'ies'}). Selected ${dedupeSelectedIds.size} to delete.`;
  }
  dedupeDeleteBtnEl.disabled = dedupeSelectedIds.size === 0;
  dedupeDeleteBtnEl.textContent =
    dedupeSelectedIds.size > 0
      ? `Delete Selected (${dedupeSelectedIds.size})`
      : 'Delete Selected';
}

function renderDedupeList(): void {
  dedupeListEl.innerHTML = '';
  if (dedupeGroups.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'padding:28px; text-align:center; color:var(--text-muted); font-size:12px;';
    empty.textContent = 'All saved requests are unique based on the selected criteria.';
    dedupeListEl.appendChild(empty);
    updateDedupeSummary();
    return;
  }

  dedupeGroups.forEach((group) => {
    const first = group.items[0];
    const groupEl = document.createElement('div');
    groupEl.className = 'dedupe-group';

    const titleEl = document.createElement('div');
    titleEl.className = 'dedupe-group-title';
    const m = document.createElement('span');
    m.className = `method-tag method-${first.method}`;
    m.textContent = first.method;
    const urlSpan = document.createElement('span');
    urlSpan.style.cssText = 'flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
    urlSpan.textContent = first.url || '(empty URL)';
    const countSpan = document.createElement('span');
    countSpan.className = 'tag';
    countSpan.textContent = `${group.items.length} copies`;
    titleEl.append(m, urlSpan, countSpan);
    groupEl.appendChild(titleEl);

    group.items.forEach((item) => {
      const row = document.createElement('label');
      row.className = 'dedupe-item';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = dedupeSelectedIds.has(item.id);

      const keepBadge = document.createElement('span');
      keepBadge.className = 'dedupe-keep-badge';
      keepBadge.textContent = 'Keep';
      keepBadge.style.display = cb.checked ? 'none' : 'inline-block';

      cb.addEventListener('change', () => {
        if (cb.checked) dedupeSelectedIds.add(item.id);
        else dedupeSelectedIds.delete(item.id);
        keepBadge.style.display = cb.checked ? 'none' : 'inline-block';
        updateDedupeSummary();
      });

      const nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
      const folderPrefix = item.folder ? `[${item.folder}] ` : '';
      nameSpan.textContent = `${folderPrefix}${item.name || 'Untitled Request'}`;

      row.append(cb, nameSpan, keepBadge);
      groupEl.appendChild(row);
    });

    dedupeListEl.appendChild(groupEl);
  });

  updateDedupeSummary();
}

function scanDuplicates(autoSelect = true): void {
  const proj = getActiveProject();
  const buckets = new Map<string, RequestDraft[]>();
  proj.saved.forEach((item) => {
    const sig = buildDuplicateSignature(item);
    const arr = buckets.get(sig) || [];
    arr.push(item);
    buckets.set(sig, arr);
  });

  dedupeGroups = Array.from(buckets.entries())
    .filter(([, items]) => items.length > 1)
    .map(([signature, items]) => ({ signature, items }));

  if (autoSelect) {
    dedupeSelectedIds = new Set<string>();
    dedupeGroups.forEach((g) => {
      g.items.slice(1).forEach((item) => dedupeSelectedIds.add(item.id));
    });
  }
  renderDedupeList();
}

function openDedupeModal(): void {
  dedupeModalEl.style.display = 'flex';
  scanDuplicates(true);
}

function closeDedupeModal(): void {
  dedupeModalEl.style.display = 'none';
}

btnDedupeRequestsEl.addEventListener('click', openDedupeModal);
$<HTMLButtonElement>('dedupe-modal-close').addEventListener('click', closeDedupeModal);
$<HTMLButtonElement>('dedupe-modal-cancel').addEventListener('click', closeDedupeModal);
dedupeModalEl.addEventListener('click', (e) => {
  if (e.target === dedupeModalEl) closeDedupeModal();
});
dedupeModeSelectEl.addEventListener('change', () => scanDuplicates(true));
dedupeSameFolderCbEl.addEventListener('change', () => scanDuplicates(true));
dedupeAutoSelectBtnEl.addEventListener('click', () => scanDuplicates(true));

dedupeDeleteBtnEl.addEventListener('click', async () => {
  const count = dedupeSelectedIds.size;
  if (count === 0) return;

  const ok = await openConfirmModal(
    'Delete Duplicate Requests',
    `Delete ${count} selected duplicate request${count === 1 ? '' : 's'}?`,
    'Delete Selected'
  );
  if (!ok) return;

  const proj = getActiveProject();
  proj.saved = proj.saved.filter((item) => !dedupeSelectedIds.has(item.id));
  renderSidebar();
  await persistWorkspace();
  closeDedupeModal();
  showToast(`✓ Removed ${count} duplicate request${count === 1 ? '' : 's'}.`);
});

// Unsaved Changes Diff Modal
const unsavedDiffModalEl = $<HTMLDivElement>('unsaved-diff-modal');
const unsavedDiffTitleEl = $<HTMLElement>('unsaved-diff-title');
const unsavedDiffSubtitleEl = $<HTMLDivElement>('unsaved-diff-subtitle');
const unsavedDiffListEl = $<HTMLDivElement>('unsaved-diff-list');
let unsavedDiffTabId = '';

function closeUnsavedDiffModal(): void {
  unsavedDiffModalEl.style.display = 'none';
}

function openUnsavedDiffModal(tabId: string): void {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const tab = store.tabs.find((t) => t.tabId === tabId);
  if (!tab) return;

  const draft = store.activeTabId === tabId ? collectCurrentDraft() : tab.draft;
  if (store.activeTabId === tabId) tab.draft = draft;

  unsavedDiffTabId = tabId;
  const label = draft.name || draft.url || 'Untitled Request';
  unsavedDiffTitleEl.textContent = `Unsaved Diff — ${draft.method} ${label}`;
  const diffs = buildDraftDiffDetails(draft, proj);
  unsavedDiffSubtitleEl.textContent =
    diffs.length > 0
      ? `${diffs.length} changed field${diffs.length === 1 ? '' : 's'} compared to Saved version:`
      : 'No differences compared to Saved version.';

  unsavedDiffListEl.innerHTML = '';
  if (diffs.length === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'padding:24px; text-align:center; color:var(--text-muted); font-size:12px;';
    empty.textContent = 'Everything matches the saved request.';
    unsavedDiffListEl.appendChild(empty);
  } else {
    diffs.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'replace-preview-row';
      const fieldTitle = document.createElement('div');
      fieldTitle.style.cssText = 'font-size:12px; font-weight:600; color:var(--text);';
      fieldTitle.textContent = d.field;
      const oldEl = document.createElement('div');
      oldEl.className = 'replace-diff-line old';
      oldEl.textContent = `- ${d.before}`;
      const newEl = document.createElement('div');
      newEl.className = 'replace-diff-line new';
      newEl.textContent = `+ ${d.after}`;
      row.append(fieldTitle, oldEl, newEl);
      unsavedDiffListEl.appendChild(row);
    });
  }

  unsavedDiffModalEl.style.display = 'flex';
}

$<HTMLButtonElement>('unsaved-diff-close').addEventListener('click', closeUnsavedDiffModal);
$<HTMLButtonElement>('unsaved-diff-cancel').addEventListener('click', closeUnsavedDiffModal);
unsavedDiffModalEl.addEventListener('click', (e) => {
  if (e.target === unsavedDiffModalEl) closeUnsavedDiffModal();
});

$<HTMLButtonElement>('unsaved-diff-save').addEventListener('click', async () => {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const tab = store.tabs.find((t) => t.tabId === unsavedDiffTabId);
  if (!tab) return;
  const draft = store.activeTabId === tab.tabId ? collectCurrentDraft() : tab.draft;
  saveSingleTabDraft(proj, tab, draft);
  renderSidebar();
  renderRequestTabs();
  await persistWorkspace();
  closeUnsavedDiffModal();
  showToast('✓ Saved changes.');
});

$<HTMLButtonElement>('unsaved-diff-discard').addEventListener('click', async () => {
  const proj = getActiveProject();
  const store = getProjectTabStore(proj.id);
  const tab = store.tabs.find((t) => t.tabId === unsavedDiffTabId);
  if (!tab) return;
  discardSingleTabDraft(proj, tab);
  if (store.activeTabId === tab.tabId) {
    loadDraftIntoUi(tab.draft);
  }
  renderRequestTabs();
  await persistWorkspace();
  closeUnsavedDiffModal();
  showToast('Discarded unsaved changes.');
});

// Software Updater (Manual + Auto-check)
interface UpdateAsset {
  name: string;
  downloadUrl: string;
  size: number;
}

interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  assets: UpdateAsset[];
}

const UPDATE_AUTO_KEY = 'litepost_auto_check_updates';
const UPDATE_SKIP_KEY = 'litepost_skipped_version';

const btnCheckUpdatesEl = $<HTMLButtonElement>('btn-check-updates');
const updateModalEl = $<HTMLDivElement>('update-modal');
const updateCurrentVerEl = $<HTMLElement>('update-current-ver');
const updateStatusBadgeEl = $<HTMLSpanElement>('update-status-badge');
const updateAutoCheckCbEl = $<HTMLInputElement>('update-auto-check-cb');
const updateErrorEl = $<HTMLDivElement>('update-error');
const updateNotesWrapEl = $<HTMLDivElement>('update-notes-wrap');
const updateNotesEl = $<HTMLPreElement>('update-notes');
const updateAssetRowEl = $<HTMLDivElement>('update-asset-row');
const updateAssetSelectEl = $<HTMLSelectElement>('update-asset-select');
const btnUpdateRecheckEl = $<HTMLButtonElement>('btn-update-recheck');
const btnUpdateSkipEl = $<HTMLButtonElement>('btn-update-skip');
const btnUpdateGithubEl = $<HTMLButtonElement>('btn-update-github');
const btnUpdateInstallEl = $<HTMLButtonElement>('btn-update-install');

let latestUpdateResult: UpdateCheckResult | null = null;
let pendingNativeUpdate: Update | null = null;
let appVersionStr = '0.6.0';

function isAutoCheckEnabled(): boolean {
  return localStorage.getItem(UPDATE_AUTO_KEY) !== 'false';
}

function updateTopButtonState(res: UpdateCheckResult | null): void {
  const skipped = localStorage.getItem(UPDATE_SKIP_KEY);
  if (res && res.hasUpdate && res.latestVersion !== skipped) {
    btnCheckUpdatesEl.textContent = `Update v${res.latestVersion}`;
    btnCheckUpdatesEl.classList.add('has-update');
    btnCheckUpdatesEl.setAttribute('data-tip', `New version v${res.latestVersion} available`);
  } else {
    btnCheckUpdatesEl.textContent = `v${appVersionStr}`;
    btnCheckUpdatesEl.classList.remove('has-update');
    btnCheckUpdatesEl.setAttribute('data-tip', 'Check for Updates');
  }
}

function renderUpdateModalState(res: UpdateCheckResult | null, errMsg?: string): void {
  updateCurrentVerEl.textContent = `v${appVersionStr}`;
  updateAutoCheckCbEl.checked = isAutoCheckEnabled();
  updateErrorEl.style.display = 'none';
  updateNotesWrapEl.style.display = 'none';
  updateAssetRowEl.style.display = 'none';
  btnUpdateSkipEl.style.display = 'none';
  btnUpdateGithubEl.style.display = 'none';
  btnUpdateInstallEl.style.display = 'none';

  if (errMsg) {
    updateStatusBadgeEl.textContent = 'Check failed';
    updateStatusBadgeEl.className = 'update-status-badge';
    updateErrorEl.textContent = errMsg;
    updateErrorEl.style.display = 'block';
    return;
  }

  if (!res) {
    updateStatusBadgeEl.textContent = 'Checking...';
    updateStatusBadgeEl.className = 'update-status-badge';
    return;
  }

  if (res.hasUpdate) {
    updateStatusBadgeEl.textContent = `New: v${res.latestVersion}`;
    updateStatusBadgeEl.className = 'update-status-badge available';
    updateNotesWrapEl.style.display = 'flex';
    updateNotesEl.textContent = res.releaseNotes.trim() || res.releaseName || `Release v${res.latestVersion}`;
    btnUpdateSkipEl.style.display = 'inline-block';
    btnUpdateGithubEl.style.display = 'inline-block';

    updateAssetSelectEl.innerHTML = '';
    const sortedAssets = [...res.assets].sort((a, b) => {
      const score = (n: string) =>
        n.endsWith('-setup.exe') ? 0 : n.endsWith('.msi') ? 1 : n.endsWith('.exe') ? 2 : 3;
      return score(a.name.toLowerCase()) - score(b.name.toLowerCase());
    });
    if (sortedAssets.length > 0) {
      sortedAssets.forEach((a) => {
        const opt = document.createElement('option');
        opt.value = a.downloadUrl;
        opt.dataset.filename = a.name;
        const mb = (a.size / (1024 * 1024)).toFixed(2);
        opt.textContent = `${a.name} (${mb} MB)`;
        updateAssetSelectEl.appendChild(opt);
      });
      updateAssetRowEl.style.display = 'flex';
      btnUpdateInstallEl.style.display = 'inline-block';
      btnUpdateInstallEl.textContent = pendingNativeUpdate
        ? 'Install & Restart (Auto)'
        : 'Download & Install';
    } else if (pendingNativeUpdate) {
      btnUpdateInstallEl.style.display = 'inline-block';
      btnUpdateInstallEl.textContent = 'Install & Restart (Auto)';
    }
  } else {
    updateStatusBadgeEl.textContent = 'Up to date';
    updateStatusBadgeEl.className = 'update-status-badge latest';
    if (res.releaseUrl) {
      btnUpdateGithubEl.style.display = 'inline-block';
    }
  }
}

async function runUpdateCheck(silent: boolean): Promise<void> {
  if (!silent) {
    renderUpdateModalState(null);
    btnUpdateRecheckEl.disabled = true;
  }
  try {
    pendingNativeUpdate = null;
    try {
      const native = await check();
      if (native) {
        pendingNativeUpdate = native;
      }
    } catch {
      // Fall back to GitHub Releases API when latest.json is missing or in dev/portable mode
    }

    const res = await invoke<UpdateCheckResult>('check_for_updates');
    if (pendingNativeUpdate && !res.hasUpdate) {
      res.hasUpdate = true;
      res.latestVersion = pendingNativeUpdate.version.replace(/^v/i, '');
      res.releaseNotes = pendingNativeUpdate.body || res.releaseNotes;
    }
    latestUpdateResult = res;
    appVersionStr = res.currentVersion || appVersionStr;
    updateTopButtonState(res);
    if (!silent || updateModalEl.style.display !== 'none') {
      renderUpdateModalState(res);
    }
  } catch (err) {
    if (!silent) {
      renderUpdateModalState(null, String(err));
    }
  } finally {
    btnUpdateRecheckEl.disabled = false;
  }
}

function closeUpdateModal(): void {
  updateModalEl.style.display = 'none';
}

btnCheckUpdatesEl.addEventListener('click', () => {
  updateModalEl.style.display = 'flex';
  if (latestUpdateResult) {
    renderUpdateModalState(latestUpdateResult);
  } else {
    void runUpdateCheck(false);
  }
});

$<HTMLButtonElement>('update-modal-close').addEventListener('click', closeUpdateModal);
$<HTMLButtonElement>('update-modal-cancel').addEventListener('click', closeUpdateModal);
updateModalEl.addEventListener('click', (e) => {
  if (e.target === updateModalEl) closeUpdateModal();
});

updateAutoCheckCbEl.addEventListener('change', () => {
  localStorage.setItem(UPDATE_AUTO_KEY, updateAutoCheckCbEl.checked ? 'true' : 'false');
});

btnUpdateRecheckEl.addEventListener('click', () => {
  void runUpdateCheck(false);
});

btnUpdateSkipEl.addEventListener('click', () => {
  if (latestUpdateResult?.latestVersion) {
    localStorage.setItem(UPDATE_SKIP_KEY, latestUpdateResult.latestVersion);
    updateTopButtonState(latestUpdateResult);
  }
  closeUpdateModal();
  showToast('Skipped update notification for this version.');
});

btnUpdateGithubEl.addEventListener('click', () => {
  if (!latestUpdateResult?.releaseUrl) return;
  void invoke('open_external_url', { url: latestUpdateResult.releaseUrl });
});

btnUpdateInstallEl.addEventListener('click', async () => {
  if (pendingNativeUpdate) {
    btnUpdateInstallEl.disabled = true;
    btnUpdateInstallEl.textContent = 'Downloading 0%...';
    updateErrorEl.style.display = 'none';
    try {
      let downloaded = 0;
      let contentLength = 0;
      await pendingNativeUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          contentLength = event.data.contentLength || 0;
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          if (contentLength > 0) {
            const pct = Math.min(100, Math.round((downloaded / contentLength) * 100));
            btnUpdateInstallEl.textContent = `Downloading ${pct}%...`;
          } else {
            btnUpdateInstallEl.textContent = 'Downloading...';
          }
        } else if (event.event === 'Finished') {
          btnUpdateInstallEl.textContent = 'Installing & restarting...';
        }
      });
      await relaunch();
      return;
    } catch (err) {
      // If native auto-update fails (e.g. portable exe), show error and allow manual download fallback
      updateErrorEl.textContent = `Auto-update failed (${String(err)}). You can still download manually below.`;
      updateErrorEl.style.display = 'block';
      pendingNativeUpdate = null;
      btnUpdateInstallEl.disabled = false;
      btnUpdateInstallEl.textContent = 'Download & Install';
      return;
    }
  }

  const opt = updateAssetSelectEl.selectedOptions[0];
  const url = opt?.value;
  const fileName = opt?.dataset.filename || 'LitePost-update.exe';
  if (!url) return;

  btnUpdateInstallEl.disabled = true;
  btnUpdateInstallEl.textContent = 'Downloading...';
  updateErrorEl.style.display = 'none';
  try {
    const savedPath = await invoke<string>('download_and_open_update', { url, fileName });
    showToast(`✓ Downloaded & launched: ${savedPath}`);
    closeUpdateModal();
  } catch (err) {
    updateErrorEl.textContent = String(err);
    updateErrorEl.style.display = 'block';
  } finally {
    btnUpdateInstallEl.disabled = false;
    btnUpdateInstallEl.textContent = 'Download & Install';
  }
});

async function initUpdater(): Promise<void> {
  try {
    appVersionStr = await invoke<string>('get_app_version');
  } catch {
    // keep fallback version
  }
  updateTopButtonState(null);
  if (isAutoCheckEnabled()) {
    setTimeout(() => {
      void runUpdateCheck(true);
    }, 3000);
  }
}

function stepActiveTab(delta: number): void {
  const store = getProjectTabStore(getActiveProject().id);
  if (store.tabs.length <= 1) return;
  const curIdx = store.tabs.findIndex((t) => t.tabId === store.activeTabId);
  const nextIdx = (curIdx + delta + store.tabs.length) % store.tabs.length;
  switchToTab(store.tabs[nextIdx].tabId);
}

// Mouse back/forward buttons for tab switching
window.addEventListener('mouseup', (e) => {
  if (e.button === 3) {
    e.preventDefault();
    stepActiveTab(-1);
  } else if (e.button === 4) {
    e.preventDefault();
    stepActiveTab(1);
  }
});

// Smart Clipboard cURL Detection
const clipboardBannerEl = $<HTMLDivElement>('clipboard-curl-banner');
const clipboardCurlTextEl = $<HTMLSpanElement>('clipboard-curl-text');
let detectedClipboardCurl = '';
let dismissedClipboardCurl = '';

function hideClipboardBanner(): void {
  clipboardBannerEl.style.display = 'none';
}

function importCurlIntoNewTab(rawCurl: string): void {
  const parsed = parseCurlToDraft(rawCurl, uid);
  openDraftInTab({
    ...createEmptyDraft(),
    ...parsed,
    id: uid(),
    updatedAt: Date.now(),
  });
  showToast('✓ Imported cURL into new tab.');
}

async function importCurlFromClipboardInteractive(): Promise<void> {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text || !isCurlCommand(text)) {
      showToast('Clipboard does not contain a cURL command.');
      return;
    }
    importCurlIntoNewTab(text);
    dismissedClipboardCurl = text;
    hideClipboardBanner();
  } catch {
    showToast('Unable to read clipboard.');
  }
}

async function checkClipboardForCurl(): Promise<void> {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (!text || text === dismissedClipboardCurl || !isCurlCommand(text)) {
      return;
    }
    detectedClipboardCurl = text;
    const preview = text.replace(/\s+/g, ' ').slice(0, 56);
    clipboardCurlTextEl.textContent = `cURL detected: ${preview}${text.length > 56 ? '...' : ''}`;
    clipboardBannerEl.style.display = 'flex';
  } catch {
    // Clipboard permission denied or empty; ignore silently
  }
}

$<HTMLButtonElement>('btn-clipboard-curl-import').addEventListener('click', () => {
  if (detectedClipboardCurl) {
    importCurlIntoNewTab(detectedClipboardCurl);
    dismissedClipboardCurl = detectedClipboardCurl;
  }
  hideClipboardBanner();
});

$<HTMLButtonElement>('btn-clipboard-curl-dismiss').addEventListener('click', () => {
  dismissedClipboardCurl = detectedClipboardCurl;
  hideClipboardBanner();
});

window.addEventListener('focus', () => {
  void checkClipboardForCurl();
});

// Workspace Sync & OS Keychain Modal
interface WorkspaceLocationInfo {
  currentPath: string;
  customDir?: string | null;
  defaultDir: string;
}

const syncModalEl = $<HTMLDivElement>('sync-modal');
const syncCurrentPathEl = $<HTMLDivElement>('sync-current-path');
const syncKeychainCbEl = $<HTMLInputElement>('sync-keychain-cb');
const syncErrorEl = $<HTMLDivElement>('sync-error');

function closeSyncModal(): void {
  syncModalEl.style.display = 'none';
}

async function refreshSyncModal(): Promise<void> {
  syncErrorEl.style.display = 'none';
  syncKeychainCbEl.checked = isKeychainEnabled();
  try {
    const info = await invoke<WorkspaceLocationInfo>('get_workspace_location');
    syncCurrentPathEl.textContent = info.currentPath;
  } catch (err) {
    syncErrorEl.textContent = String(err);
    syncErrorEl.style.display = 'block';
  }
}

async function openSyncModal(): Promise<void> {
  optionsPopoverEl.style.display = 'none';
  syncModalEl.style.display = 'flex';
  await refreshSyncModal();
}

$<HTMLButtonElement>('btn-open-sync').addEventListener('click', () => {
  void openSyncModal();
});
$<HTMLButtonElement>('sync-modal-close').addEventListener('click', closeSyncModal);
$<HTMLButtonElement>('sync-modal-cancel').addEventListener('click', closeSyncModal);
syncModalEl.addEventListener('click', (e) => {
  if (e.target === syncModalEl) closeSyncModal();
});

syncKeychainCbEl.addEventListener('change', () => {
  localStorage.setItem(USE_KEYCHAIN_KEY, syncKeychainCbEl.checked ? 'true' : 'false');
  void persistWorkspace();
  showToast(
    syncKeychainCbEl.checked
      ? '✓ Secret variables will be stored in OS Keychain.'
      : 'OS Keychain masking disabled.'
  );
});

$<HTMLButtonElement>('btn-sync-choose-dir').addEventListener('click', async () => {
  syncErrorEl.style.display = 'none';
  try {
    const selected = await openDialog({ directory: true, multiple: false, title: 'Choose Workspace Sync Folder' });
    if (!selected || typeof selected !== 'string') return;
    await invoke<WorkspaceLocationInfo>('set_workspace_dir', { customDir: selected });
    await persistWorkspace();
    await refreshSyncModal();
    showToast(`✓ Workspace synced to: ${selected}`);
  } catch (err) {
    syncErrorEl.textContent = String(err);
    syncErrorEl.style.display = 'block';
  }
});

$<HTMLButtonElement>('btn-sync-reset-dir').addEventListener('click', async () => {
  syncErrorEl.style.display = 'none';
  try {
    await invoke<WorkspaceLocationInfo>('set_workspace_dir', { customDir: null });
    await persistWorkspace();
    await refreshSyncModal();
    showToast('✓ Workspace path reset to default.');
  } catch (err) {
    syncErrorEl.textContent = String(err);
    syncErrorEl.style.display = 'block';
  }
});

function initPlatformExperience(): void {
  if (!IS_MAC) return;
  document.body.classList.add('is-macos');
  document.querySelectorAll<HTMLElement>('[data-tip]').forEach((el) => {
    const v = el.getAttribute('data-tip');
    if (v && v.includes('Ctrl+')) el.setAttribute('data-tip', v.replace(/Ctrl\+/g, '⌘'));
  });
  document.querySelectorAll<HTMLElement>('[title]').forEach((el) => {
    const v = el.getAttribute('title');
    if (v && v.includes('Ctrl+')) el.setAttribute('title', v.replace(/Ctrl\+/g, '⌘'));
  });
  document.querySelectorAll<HTMLInputElement>('input[placeholder]').forEach((el) => {
    const v = el.getAttribute('placeholder');
    if (v && v.includes('Ctrl+')) el.setAttribute('placeholder', v.replace(/Ctrl\+/g, '⌘'));
  });
}

// Init
initPlatformExperience();
applySplitLayout(localStorage.getItem('litepost_layout') === 'horizontal');
attachEnvVarInteraction(reqUrlEl);
attachEnvVarInteraction(bodyEditorEl);
attachEnvVarInteraction(authBearerTokenEl);
attachEnvVarInteraction(authBasicUserEl);
attachEnvVarInteraction(replaceFindInputEl);
attachEnvVarInteraction(replaceWithInputEl);
loadDraftIntoUi(getActiveTab().draft);
renderProjectAndEnvSelectors();
renderRequestTabs();
void loadWorkspace();
void initUpdater();
