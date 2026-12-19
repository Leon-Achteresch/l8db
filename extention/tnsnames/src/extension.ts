import type { ExtensionContext, Json, L8dbApi, TreeItem } from "@l8db/extension-api";

export interface TnsEntry {
  alias: string;
  host: string | null;
  port: number | null;
  service: string | null;
  sid: string | null;
  descriptor: string;
}

const VIEW = "tns.aliases";
const STORE = "entries";
const MAX_ENTRIES = 500;

function strip(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => line.split("#")[0])
    .join("\n");
}

function value(descriptor: string, key: string) {
  const match = new RegExp(`\\(\\s*${key}\\s*=\\s*([^()]*?)\\s*\\)`, "i").exec(descriptor);
  return match?.[1] ? match[1] : null;
}

export function parseTnsNames(text: string): TnsEntry[] {
  const source = strip(text);
  const entries = new Map<string, TnsEntry>();
  let index = 0;
  while (index < source.length) {
    const equals = source.indexOf("=", index);
    if (equals < 0) break;
    const names = source
      .slice(index, equals)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    let cursor = equals + 1;
    while (cursor < source.length && /\s/.test(source[cursor] ?? "")) cursor++;
    if (source[cursor] !== "(") {
      const end = source.indexOf("\n", cursor);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    let depth = 0;
    let end = cursor;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    const descriptor = source
      .slice(cursor, end + 1)
      .replace(/\s+/g, " ")
      .replace(/\s*([()=])\s*/g, "$1");
    index = end + 1;
    if (depth !== 0) break;
    const port = Number(value(descriptor, "PORT"));
    for (const alias of names) {
      if (!/^[\w.$-]+$/.test(alias) || alias.toLowerCase() === "ifile") continue;
      entries.set(alias.toLowerCase(), {
        alias,
        host: value(descriptor, "HOST"),
        port: Number.isInteger(port) && port > 0 ? port : null,
        service: value(descriptor, "SERVICE_NAME"),
        sid: value(descriptor, "SID"),
        descriptor,
      });
    }
  }
  return [...entries.values()]
    .sort((a, b) => a.alias.localeCompare(b.alias, undefined, { sensitivity: "base" }))
    .slice(0, MAX_ENTRIES);
}

export function describe(entry: TnsEntry) {
  const target = entry.service ?? (entry.sid ? `SID ${entry.sid}` : "");
  const address = entry.host ? `${entry.host}${entry.port ? `:${entry.port}` : ""}` : "";
  return [address, target].filter(Boolean).join("/");
}

export function connectionUrl(entry: TnsEntry, user: string) {
  const auth = encodeURIComponent(user);
  const host =
    entry.host && /^[\w.:[\]-]+$/.test(entry.host) ? entry.host : encodeURIComponent(entry.alias);
  const port = entry.port ? `:${entry.port}` : "";
  return `oracle://${auth}@${host}${port}/?connect_string=${encodeURIComponent(entry.descriptor)}`;
}

export function toTree(entries: TnsEntry[]): TreeItem[] {
  return entries.map((entry) => ({
    id: entry.alias.toLowerCase(),
    label: entry.alias,
    description: describe(entry),
    icon: "database",
    command: "tns.connect",
    commandArguments: entry.alias,
  }));
}

async function stored(api: L8dbApi): Promise<TnsEntry[]> {
  const entries = await api.storage.get(STORE);
  return Array.isArray(entries) ? (entries as unknown as TnsEntry[]) : [];
}

async function render(api: L8dbApi, entries: TnsEntry[]) {
  await api.views.setTreeData(
    VIEW,
    entries.length
      ? toTree(entries)
      : [{ id: "load", label: "tnsnames.ora laden", icon: "folder", command: "tns.load" }],
  );
}

async function load(api: L8dbApi) {
  const path = await api.workspace.showOpenDialog("tnsnames.ora wählen");
  if (!path) return;
  const entries = parseTnsNames(await api.workspace.readTextFile(path));
  if (!entries.length) {
    await api.notifications.showWarning("Keine TNS-Einträge in der Datei gefunden.");
    return;
  }
  await api.storage.set(STORE, entries as unknown as Json);
  await render(api, entries);
}

async function connect(api: L8dbApi, payload?: Json) {
  const entries = await stored(api);
  let alias = typeof payload === "string" ? payload : null;
  if (!alias) {
    const picked = await api.window.showQuickPick(
      entries.map((entry) => ({ label: entry.alias, description: describe(entry) })),
      { placeholder: "TNS-Alias" },
    );
    const first = picked?.[0];
    alias = typeof first === "string" ? first : (first?.label ?? null);
  }
  const entry = entries.find((candidate) => candidate.alias === alias);
  if (!entry) {
    if (!entries.length) await load(api);
    return;
  }
  const user = (await api.window.showInputBox({ prompt: `Benutzer für ${entry.alias}` }))?.trim();
  if (!user) return;
  const password = await api.window.showInputBox({ prompt: "Passwort (optional)", password: true });
  if (password === undefined) return;
  const id = `tns-${entry.alias.toLowerCase()}-${user.toLowerCase()}`;
  const name = `${entry.alias} (${user})`;
  const connectionString = connectionUrl(entry, user);
  const result = await api.connections.save([
    {
      id,
      name,
      kind: "oracle",
      connectionString,
      password: password || null,
      profile: { id, name, kind: "oracle", connectionString },
    },
  ]);
  if (result.skipped.length)
    await api.notifications.showError(`${name} konnte nicht gespeichert werden.`);
  else await api.notifications.showInfo(`${name} ${result.added ? "angelegt" : "aktualisiert"}.`);
}

export async function activate(context: ExtensionContext, api: L8dbApi) {
  context.subscriptions.push(
    api.commands.registerCommand("tns.load", () => load(api)),
    api.commands.registerCommand("tns.connect", (payload) => connect(api, payload)),
  );
  await render(api, await stored(api));
}

export function deactivate() {}
