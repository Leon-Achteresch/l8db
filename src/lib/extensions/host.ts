import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { redactSecrets } from "@/lib/ai/editor/redact";
import { copyText, pasteText } from "@/lib/clipboard";
import { mergeVaultConnections, toVaultConnection } from "@/lib/connection-export/vault";
import { useConnectionsStore } from "@/lib/connections";
import { executeQuery, executeQueryWithParams, isReadOnlyActive } from "@/lib/db";
import {
  listExtensionDirectory,
  readExtensionFileRange,
  readExtensionTextFile,
  statExtensionFile,
} from "@/lib/db/extension-files";
import { databaseFromConnectionString, useDbSelectionStore } from "@/lib/db-selection";
import { gridCellText } from "@/lib/grid-search";
import { loadSecret, rememberSecret } from "@/lib/secrets";
import { effectiveConnectionString, readOnlyConnectionString } from "@/lib/ssh";
import { syncAcrossWindows } from "@/lib/window-sync";
import { version } from "../../../package.json";
import type {
  CoreServices,
  DatabaseInfo,
  ProcessOptions,
  ProcessOutput,
  ProcessResult,
  PromptKind,
  PromptRequest,
  PromptResult,
  QueryResult,
} from "./contracts";
import { ExtensionError } from "./contracts";
import { runFetch } from "./fetch";
import { ExtensionManager } from "./manager";
import { useExtensionPrompts } from "./prompts";
import { bindQueryParams } from "./query-params";
import { SandboxRuntime } from "./sandbox-runtime";
import { EXTENSION_STORAGE_REVISION, TauriExtensionStorage } from "./tauri-storage";

export function createExtensionHost() {
  const database = (): DatabaseInfo | null => {
    const state = useConnectionsStore.getState();
    const connection = state.connections.find((c) => c.id === state.activeId);
    if (!connection) return null;
    return {
      connectionId: connection.id,
      name:
        useDbSelectionStore.getState().databaseByConnection[connection.id] ??
        databaseFromConnectionString(connection.connectionString) ??
        connection.name,
      kind: connection.kind,
    };
  };
  const core: CoreServices = {
    database,
    notify: (message) => toast.info(message),
    async query(request): Promise<QueryResult> {
      const state = useConnectionsStore.getState();
      const connection = state.connections.find((c) => c.id === state.activeId);
      if (!connection) throw new ExtensionError("DatabaseUnavailableError", "No active connection");
      if (request.write && isReadOnlyActive())
        throw new ExtensionError("PermissionDeniedError", "Read-only connection");
      const effective = effectiveConnectionString(connection);
      const connectionString =
        !request.write && connection.kind === "postgres"
          ? readOnlyConnectionString(effective)
          : effective;
      const databaseName =
        useDbSelectionStore.getState().databaseByConnection[connection.id] ?? undefined;
      try {
        const result =
          request.params === undefined
            ? await executeQuery(connection.kind, connectionString, request.sql, databaseName)
            : await executeQueryWithParams(
                connection.kind,
                connectionString,
                request.sql,
                bindQueryParams(request.params, connection.kind),
                databaseName,
              );
        return {
          columns: result.columns,
          rows: result.rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([key, value]) => [
                key,
                value == null ? null : gridCellText(value),
              ]),
            ),
          ),
          rowsAffected: result.rows_affected,
          executionTimeMs: result.execution_time_ms,
        };
      } catch (error) {
        throw new ExtensionError("QueryError", String(error));
      }
    },
    fetch(request) {
      return runFetch(request.url, request.options);
    },
    async clipboardRead() {
      try {
        return await pasteText();
      } catch (error) {
        throw new ExtensionError("ClipboardError", String(error));
      }
    },
    async clipboardWrite(value) {
      try {
        await copyText(value);
      } catch (error) {
        throw new ExtensionError("ClipboardError", String(error));
      }
    },
    async showOpenDialog(title) {
      const path = await open({ multiple: false, title });
      return typeof path === "string" ? path : null;
    },
    async showSaveDialog(filename) {
      const path = await save({ defaultPath: filename ?? undefined });
      return typeof path === "string" ? path : null;
    },
    async readTextFile(path, folders) {
      try {
        return folders ? await readExtensionTextFile(path, folders) : await readTextFile(path);
      } catch (error) {
        throw new ExtensionError("FilesystemError", String(error));
      }
    },
    async writeTextFile(path, contents) {
      try {
        await writeTextFile(path, contents);
      } catch (error) {
        throw new ExtensionError("FilesystemError", String(error));
      }
    },
    async runProcess(request: {
      command: string;
      options: ProcessOptions;
    }): Promise<ProcessResult> {
      try {
        return await tauriInvoke<ProcessResult>("extension_process_run", {
          command: request.command,
          options: request.options,
        });
      } catch (error) {
        throw new ExtensionError("ProcessError", String(error));
      }
    },
    async startProcess(request) {
      try {
        return await tauriInvoke<number>("extension_process_start", request);
      } catch (error) {
        throw new ExtensionError("ProcessError", String(error));
      }
    },
    async writeProcess(id, data) {
      try {
        await tauriInvoke("extension_process_write", { id, data });
      } catch (error) {
        throw new ExtensionError("ProcessError", String(error));
      }
    },
    async readProcess(id, timeoutMs) {
      try {
        return await tauriInvoke<ProcessOutput>("extension_process_read", { id, timeoutMs });
      } catch (error) {
        throw new ExtensionError("ProcessError", String(error));
      }
    },
    async stopProcess(id) {
      await tauriInvoke("extension_process_stop", { id }).catch(() => undefined);
    },
    prompt<T extends PromptKind>(request: PromptRequest & { kind: T }): Promise<PromptResult<T>> {
      return useExtensionPrompts.getState().request(request);
    },
    async listConnections() {
      const saved = useConnectionsStore.getState().connections.filter((c) => !c.temporary);
      return Promise.all(
        saved.map(async (connection) =>
          toVaultConnection(connection, await loadSecret(connection.id).catch(() => null)),
        ),
      );
    },
    async saveConnections(items) {
      const store = useConnectionsStore.getState();
      const merge = mergeVaultConnections(items, store.connections);
      for (const [id, password] of merge.passwords)
        await rememberSecret(id, password).catch(() => undefined);
      const updated = new Map(merge.updated.map((connection) => [connection.id, connection]));
      useConnectionsStore.setState((state) => ({
        connections: state.connections.map(
          (connection) => updated.get(connection.id) ?? connection,
        ),
      }));
      store.addImported(merge.added);
      return { added: merge.added.length, updated: merge.updated.length, skipped: merge.skipped };
    },
    async removeConnections(ids) {
      const store = useConnectionsStore.getState();
      const known = new Set(
        store.connections.filter((connection) => !connection.temporary).map((c) => c.id),
      );
      const targets = [...new Set(ids)].filter((id) => known.has(id));
      for (const id of targets) store.removeConnection(id);
      return targets.length;
    },
    async showFolderDialog(title) {
      const path = await open({ multiple: false, directory: true, title });
      return typeof path === "string" ? path : null;
    },
    async listDirectory(path, options, folders, signal) {
      try {
        return await listExtensionDirectory(path, options, folders, signal);
      } catch (error) {
        throw new ExtensionError("FilesystemError", String(error));
      }
    },
    async statFile(path, folders) {
      try {
        return await statExtensionFile(path, folders);
      } catch (error) {
        throw new ExtensionError("FilesystemError", String(error));
      }
    },
    async readFileRange(path, offset, length, folders) {
      try {
        return await readExtensionFileRange(path, offset, length, folders);
      } catch (error) {
        throw new ExtensionError("FilesystemError", String(error));
      }
    },
    async redactText(connectionId, text) {
      const masked = await tauriInvoke<string>("extension_redact_text", { connectionId, text });
      return redactSecrets(masked);
    },
    async openTarget(target) {
      const { openExtensionTarget } = await import("./open-target");
      await openExtensionTarget(target);
    },
    async revealPanel(panel) {
      const { revealExtensionPanel } = await import("./open-target");
      await revealExtensionPanel(panel);
    },
    async askAi(prompt, send) {
      const { askExtensionAi } = await import("./open-target");
      askExtensionAi(prompt, send);
    },
  };
  const manager = new ExtensionManager(
    new TauriExtensionStorage(),
    new SandboxRuntime(),
    core,
    version,
  );
  let dispose: (() => void) | undefined;
  return {
    manager,
    async start() {
      if (dispose) return;
      await manager.discover();
      let previous: DatabaseInfo | null = null;
      let transitions = Promise.resolve();
      const update = () => {
        const current = database();
        if (JSON.stringify(current) === JSON.stringify(previous)) return;
        const closed = previous;
        previous = current;
        transitions = transitions
          .then(async () => {
            if (closed) manager.events.emit("databaseClosed", closed);
            if (current) {
              await manager.trigger("onDatabaseOpen");
              manager.events.emit("databaseOpened", current);
            }
            manager.events.emit("activeDatabaseChanged", current);
          })
          .catch((error) => manager.log("host", "error", String(error)));
      };
      const storage = syncAcrossWindows(EXTENSION_STORAGE_REVISION, () => {
        void manager
          .refreshInstalled()
          .catch((error) => manager.log("host", "error", String(error)));
      });
      const connections = useConnectionsStore.subscribe(update);
      const selections = useDbSelectionStore.subscribe(update);
      dispose = () => {
        storage();
        connections();
        selections();
      };
      await manager.trigger("onStartup");
      update();
    },
    dispose() {
      dispose?.();
      dispose = undefined;
    },
  };
}
