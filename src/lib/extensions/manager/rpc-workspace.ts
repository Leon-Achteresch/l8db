import type { RoutineType } from "../../../../packages/extension-api/src";
import type { Json, ListDirectoryOptions, OpenTarget } from "../contracts";
import { ExtensionError } from "../contracts";
import type { RpcContext, RpcHandler } from "./rpc-context";

const IDENTIFIER = /^[^\0\r\n]{1,256}$/;
const ROUTINE_TYPES = [
  "PACKAGE",
  "PACKAGE BODY",
  "PROCEDURE",
  "FUNCTION",
  "TRIGGER",
  "TYPE",
  "TYPE BODY",
];

function record(value: Json | undefined): Record<string, Json> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : null;
}

function identifier(value: Json | undefined, name: string): string {
  if (typeof value !== "string" || !IDENTIFIER.test(value))
    throw new ExtensionError("ProtocolError", `Invalid ${name}`);
  return value;
}

async function handleShowFolderDialog(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  const path = await ctx.core.showFolderDialog(ctx.optionalText(0, 256));
  if (path) {
    if (!ctx.extension.enabled || !ctx.sessionActive())
      throw new ExtensionError("ExtensionDisabledError", ctx.id);
    await ctx.folders.allow(ctx.id, path);
  }
  return path;
}

async function handleGrantedFolders(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  return ctx.folders.list(ctx.id);
}

async function handleRevokeFolder(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  await ctx.folders.revoke(ctx.id, ctx.text(0, 4096));
}

async function handleListDirectory(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  const path = ctx.text(0, 4096);
  const folders = await ctx.folders.require(ctx.id, path);
  const raw = record(ctx.args[1]) ?? {};
  const options: ListDirectoryOptions = {};
  if (raw.pattern !== undefined && raw.pattern !== null) {
    if (typeof raw.pattern !== "string" || raw.pattern.length > 512)
      throw new ExtensionError("ProtocolError", "Invalid pattern");
    options.pattern = raw.pattern;
  }
  if (raw.recursive !== undefined && raw.recursive !== null)
    options.recursive = raw.recursive === true;
  if (raw.limit !== undefined && raw.limit !== null) {
    if (
      typeof raw.limit !== "number" ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 5000
    )
      throw new ExtensionError("ProtocolError", "Invalid limit");
    options.limit = raw.limit;
  }
  if (!ctx.sessionActive()) throw new ExtensionError("ExtensionDisabledError", ctx.id);
  const controller = new AbortController();
  const resource = `directory:${crypto.randomUUID()}`;
  ctx.resources.set(resource, { dispose: () => controller.abort() });
  try {
    return (await ctx.core.listDirectory(
      path,
      options,
      folders,
      controller.signal,
    )) as unknown as Json;
  } finally {
    ctx.resources.delete(resource);
  }
}

async function handleStat(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  const path = ctx.text(0, 4096);
  const folders = await ctx.folders.require(ctx.id, path);
  return (await ctx.core.statFile(path, folders)) as unknown as Json;
}

async function handleReadFileRange(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "filesystem");
  const path = ctx.text(0, 4096);
  const folders = await ctx.folders.require(ctx.id, path);
  const [offset, length] = [ctx.args[1], ctx.args[2]];
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new ExtensionError("ProtocolError", "Invalid offset");
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > 4194304)
    throw new ExtensionError("ProtocolError", "Invalid length");
  return (await ctx.core.readFileRange(path, offset, length, folders)) as unknown as Json;
}

export function parseOpenTarget(value: Json | undefined): OpenTarget {
  const raw = record(value);
  if (!raw) throw new ExtensionError("ProtocolError", "Invalid open target");
  if (raw.kind === "routine") {
    const type =
      raw.type === undefined || raw.type === null ? undefined : String(raw.type).toUpperCase();
    if (type !== undefined && !ROUTINE_TYPES.includes(type))
      throw new ExtensionError("ProtocolError", "Invalid routine type");
    const line = raw.line;
    if (
      line !== undefined &&
      line !== null &&
      (typeof line !== "number" || !Number.isInteger(line) || line < 1)
    )
      throw new ExtensionError("ProtocolError", "Invalid line");
    return {
      kind: "routine",
      schema: identifier(raw.schema, "schema"),
      name: identifier(raw.name, "name"),
      type: type as RoutineType | undefined,
      line: typeof line === "number" ? line : undefined,
      member:
        raw.member === undefined || raw.member === null
          ? undefined
          : identifier(raw.member, "member"),
    };
  }
  if (raw.kind === "table") {
    if (
      raw.filter !== undefined &&
      raw.filter !== null &&
      (typeof raw.filter !== "string" || raw.filter.length > 8192)
    )
      throw new ExtensionError("ProtocolError", "Invalid filter");
    return {
      kind: "table",
      schema: identifier(raw.schema, "schema"),
      table: identifier(raw.table, "table"),
      filter: typeof raw.filter === "string" && raw.filter.trim() ? raw.filter : undefined,
      view: raw.view === true,
    };
  }
  if (raw.kind === "query") {
    if (typeof raw.sql !== "string" || !raw.sql.trim() || raw.sql.length > 262144)
      throw new ExtensionError("ProtocolError", "Invalid SQL");
    return {
      kind: "query",
      sql: raw.sql,
      title: typeof raw.title === "string" ? raw.title.slice(0, 120) : undefined,
      run: false,
    };
  }
  if (raw.kind === "jobs") return { kind: "jobs" };
  throw new ExtensionError("ProtocolError", "Unknown open target");
}

async function handleOpen(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "database:read");
  const target = parseOpenTarget(ctx.args[0]);
  if (!ctx.core.database())
    throw new ExtensionError("DatabaseUnavailableError", "No active connection");
  await ctx.core.openTarget(target);
}

async function handleRedact(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "database:read");
  const text = ctx.text(0, 1048576);
  return ctx.core.redactText(ctx.core.database()?.connectionId ?? null, text);
}

async function handleAiAsk(ctx: RpcContext): Promise<Json | void> {
  ctx.permissions.require(ctx.extension, "ai");
  const prompt = ctx.text(0, 60000);
  if (!prompt.trim()) throw new ExtensionError("ProtocolError", "Empty prompt");
  const options = record(ctx.args[1]);
  const redacted = await ctx.core.redactText(ctx.core.database()?.connectionId ?? null, prompt);
  await ctx.core.askAi(redacted, options?.send === true);
}

export const rpcWorkspaceHandlers: Record<string, RpcHandler> = {
  "workspace.showFolderDialog": handleShowFolderDialog,
  "workspace.grantedFolders": handleGrantedFolders,
  "workspace.revokeFolder": handleRevokeFolder,
  "workspace.listDirectory": handleListDirectory,
  "workspace.stat": handleStat,
  "workspace.readFileRange": handleReadFileRange,
  "workspace.open": handleOpen,
  "database.redact": handleRedact,
  "ai.ask": handleAiAsk,
};
