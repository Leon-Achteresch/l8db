export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface Disposable { dispose(): void }
export type Permission = "database:read" | "database:write" | "network" | "filesystem:extension-storage" | "filesystem" | "clipboard:read" | "clipboard:write" | "process:execute" | "connections:read" | "connections:write" | "editor:read" | "ai";
export interface ConfigurationProperty {
  type: "boolean" | "string" | "number";
  default: boolean | string | number;
  description?: string;
  enum?: (boolean | string | number)[];
}
export type ViewLocation = "sidebar" | "panel";
export interface ViewContribution {
  id: string;
  title: string;
  location: ViewLocation;
  icon?: string;
}
export interface PanelContribution {
  id: string;
  title: string;
}
export interface StatusBarContribution {
  id: string;
  alignment?: "left" | "right";
  priority?: number;
}
export type MenuLocation = "palette" | "view/title" | "view/item" | "statusBar" | "explain/toolbar" | "editor/plan" | "table/toolbar" | "editor/toolbar" | "navigation";
export interface MenuContribution {
  command: string;
  location: MenuLocation;
  view?: string;
  group?: string;
}
export interface NetworkCapabilities {
  hosts: string[];
}
export interface ProcessCapabilities {
  commands: string[];
}
export interface ExtensionCapabilities {
  network?: NetworkCapabilities;
  process?: ProcessCapabilities;
}
export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  publisher: string;
  engines: { l8db: string; api: "^1.0.0" | "^1.1.0" | "^1.2.0" | "^1.3.0" };
  main: string;
  activationEvents: ("onStartup" | "onDatabaseOpen" | `onCommand:${string}` | `onView:${string}`)[];
  permissions?: Permission[];
  dependencies?: Record<string, string>;
  capabilities?: ExtensionCapabilities;
  contributes?: {
    commands?: { id: string; title: string; icon?: string }[];
    configuration?: Record<string, ConfigurationProperty>;
    views?: ViewContribution[];
    panels?: PanelContribution[];
    statusBar?: StatusBarContribution[];
    menus?: MenuContribution[];
  };
}
export interface ExtensionContext {
  extensionId: string;
  extensionPath: string;
  storagePath: string;
  subscriptions: Disposable[];
}
export interface DatabaseInfo { connectionId: string; name: string; kind: string }
export interface QueryResult {
  columns: string[];
  rows: Record<string, string | null>[];
  rowsAffected: number | null;
  executionTimeMs: number;
}
export interface ExtensionEvents {
  databaseOpened: DatabaseInfo;
  databaseClosed: DatabaseInfo;
  activeDatabaseChanged: DatabaseInfo | null;
  configurationChanged: { keys: string[] };
}
export interface TreeItem {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  badge?: string | number;
  collapsible?: boolean;
  expanded?: boolean;
  command?: string;
  commandArguments?: Json;
  children?: TreeItem[];
}
export interface StatusBarUpdate {
  text: string;
  tooltip?: string;
  command?: string;
  background?: "info" | "warning" | "error";
}
export interface ViewSnapshot {
  extensionId: string;
  viewId: string;
  title: string;
  location: ViewLocation;
  items: TreeItem[];
}
export interface StatusBarSnapshot {
  extensionId: string;
  itemId: string;
  alignment: "left" | "right";
  priority: number;
  update: StatusBarUpdate;
}
export interface PanelSnapshot {
  extensionId: string;
  panelId: string;
  title: string;
  html: string;
  json?: JsonPanelOptions;
  open: boolean;
  updatedAt: number;
}
export interface FileEntry {
  path: string;
  name: string;
  size: number;
  modified: number | null;
  directory: boolean;
}
export interface ListDirectoryOptions {
  pattern?: string;
  recursive?: boolean;
  limit?: number;
}
export interface FileRange {
  data: string;
  offset: number;
  length: number;
  size: number;
  modified: number | null;
}
export type RoutineType = "PACKAGE" | "PACKAGE BODY" | "PROCEDURE" | "FUNCTION" | "TRIGGER" | "TYPE" | "TYPE BODY";
export type OpenTarget =
  | { kind: "routine"; schema: string; name: string; type?: RoutineType; line?: number; member?: string }
  | { kind: "table"; schema: string; table: string; filter?: string; view?: boolean }
  | { kind: "query"; sql: string; title?: string; run?: boolean }
  | { kind: "jobs" };
export interface AskAiOptions {
  send?: boolean;
}
export interface JsonPanelOptions {
  text: string;
  filename?: string;
  description?: string;
}
export interface TableSnapshot {
  connectionId: string;
  database: string | null;
  schema: string;
  table: string;
  filter: string;
  columns: string[];
  rows: Record<string, string | null>[];
}
export type EditorKind = "query" | "package-spec" | "package-body" | "function" | "procedure";
export interface EditorContext {
  editorId: string;
  editorKind: EditorKind;
  connectionKind: string;
}
export interface EditorText { text: string; version: number }
export interface EditorTextChange { editorId: string; version: number }
export interface HiddenRange { startLine: number; endLine: number }
export type PromptKind = "quickPick" | "inputBox" | "message";
export interface PromptRequest {
  kind: PromptKind;
  extensionId: string;
  title?: string;
  message?: string;
  placeholder?: string;
  level?: "info" | "warning" | "error";
  password?: boolean;
  canPickMany?: boolean;
  defaultValue?: string;
  items?: QuickPickItem[];
  actions?: string[];
}
export type PromptResult<T extends PromptKind> = T extends "quickPick"
  ? number[] | undefined
  : T extends "inputBox"
    ? string | undefined
    : string | undefined;
export interface QuickPickItem {
  label: string;
  description?: string;
  detail?: string;
  picked?: boolean;
}
export interface QuickPickOptions {
  title?: string;
  placeholder?: string;
  canPickMany?: boolean;
}
export interface InputBoxOptions {
  title?: string;
  prompt?: string;
  placeholder?: string;
  value?: string;
  password?: boolean;
}
export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}
export interface FetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
export interface ProcessOptions {
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}
export interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
export interface ProcessOutput {
  output: string;
  exited: boolean;
  status: number | null;
}
export interface ProcessSession {
  readonly id: number;
  write(data: string): Promise<void>;
  read(timeoutMs?: number): Promise<ProcessOutput>;
  stop(): Promise<void>;
}
export interface VaultConnection {
  id: string;
  name: string;
  kind: string;
  connectionString: string;
  password: string | null;
  profile: Json;
}
export interface SaveConnectionsResult { added: number; updated: number; skipped: string[] }
export interface L8dbApi {
  readonly version: "1.3.0";
  commands: {
    registerCommand(id: string, handler: (payload?: Json) => Json | void | Promise<Json | void>): Disposable;
    executeCommand(id: string, payload?: Json): Promise<Json | void>;
    getCommands(): Promise<string[]>;
    setChecked(commandId: string, editorId: string, checked: boolean): Promise<void>;
  };
  events: {
    onDatabaseOpened(listener: (event: DatabaseInfo) => void | Promise<void>): Disposable;
    onDatabaseClosed(listener: (event: DatabaseInfo) => void | Promise<void>): Disposable;
    onActiveDatabaseChanged(listener: (event: DatabaseInfo | null) => void | Promise<void>): Disposable;
  };
  notifications: {
    showInfo(message: string, ...actions: string[]): Promise<string | undefined>;
    showWarning(message: string, ...actions: string[]): Promise<string | undefined>;
    showError(message: string, ...actions: string[]): Promise<string | undefined>;
  };
  configuration: {
    get<T extends boolean | string | number>(key: string): Promise<T>;
    onDidChange(listener: (event: { keys: string[] }) => void | Promise<void>): Disposable;
  };
  database: {
    getActive(): Promise<DatabaseInfo | null>;
    query(sql: string, params?: (string | null)[]): Promise<QueryResult>;
    redact(text: string): Promise<string>;
  };
  ai: {
    ask(prompt: string, options?: AskAiOptions): Promise<void>;
  };
  network: {
    fetch(url: string, options?: FetchOptions): Promise<FetchResponse>;
  };
  secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
  clipboard: {
    readText(): Promise<string>;
    writeText(value: string): Promise<void>;
  };
  workspace: {
    showOpenDialog(title?: string): Promise<string | null>;
    showSaveDialog(filename?: string): Promise<string | null>;
    readTextFile(path: string): Promise<string>;
    writeTextFile(path: string, contents: string): Promise<void>;
    showFolderDialog(title?: string): Promise<string | null>;
    grantedFolders(): Promise<string[]>;
    revokeFolder(path: string): Promise<void>;
    listDirectory(path: string, options?: ListDirectoryOptions): Promise<FileEntry[]>;
    stat(path: string): Promise<FileEntry>;
    readFileRange(path: string, offset: number, length: number): Promise<FileRange>;
    open(target: OpenTarget): Promise<void>;
  };
  connections: {
    list(): Promise<VaultConnection[]>;
    save(connections: VaultConnection[]): Promise<SaveConnectionsResult>;
    remove(ids: string[]): Promise<number>;
  };
  editor: {
    getText(editorId: string): Promise<EditorText>;
    onDidChangeText(listener: (event: EditorTextChange) => void | Promise<void>): Disposable;
    setHiddenRanges(editorId: string, version: number, ranges: HiddenRange[]): Promise<void>;
    clearHiddenRanges(editorId: string): Promise<void>;
  };
  process: {
    run(command: string, options?: ProcessOptions): Promise<ProcessResult>;
    start(command: string, options?: ProcessOptions): Promise<ProcessSession>;
  };
  window: {
    showQuickPick(items: (string | QuickPickItem)[], options?: QuickPickOptions): Promise<(string | QuickPickItem)[] | undefined>;
    showInputBox(options?: InputBoxOptions): Promise<string | undefined>;
    showInformationMessage(message: string, ...actions: string[]): Promise<string | undefined>;
    showWarningMessage(message: string, ...actions: string[]): Promise<string | undefined>;
    showErrorMessage(message: string, ...actions: string[]): Promise<string | undefined>;
  };
  views: {
    setTreeData(viewId: string, items: TreeItem[]): Promise<void>;
    reveal(viewId: string): Promise<void>;
  };
  statusBar: {
    set(itemId: string, update: StatusBarUpdate): Promise<void>;
    hide(itemId: string): Promise<void>;
  };
  panels: {
    open(panelId: string, html?: string): Promise<void>;
    openJson(panelId: string, options: JsonPanelOptions): Promise<void>;
    reveal(panelId: string): Promise<void>;
    close(panelId: string): Promise<void>;
    postMessage(panelId: string, message: Json): Promise<void>;
    onDidReceiveMessage(panelId: string, listener: (message: Json) => void | Promise<void>): Disposable;
  };
  assets: { readText(path: string): Promise<string> };
  storage: { get(key: string): Promise<Json>; set(key: string, value: Json): Promise<void> };
  logger: { info(message: string): void; warn(message: string): void; error(message: string): void };
}
export interface ExtensionModule {
  activate(context: ExtensionContext, api: L8dbApi): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
export type ExtensionState = "discovered" | "validated" | "loaded" | "activated" | "deactivated" | "failed";
export interface ExtensionArchive { format: 1; manifest: ExtensionManifest; files: Record<string, string> }
export interface ExtensionPackage { id: string; version: string; manifest: ExtensionManifest }
export interface ExtensionRegistryProvider {
  search(query: string): Promise<ExtensionPackage[]>;
  get(extensionId: string): Promise<ExtensionPackage | null>;
  download(extensionId: string, version: string): Promise<ExtensionArchive>;
}
