import {
  type ExportedConnection,
  parseConnectionImport,
  resolveImport,
} from "@/lib/connection-export";
import { connectionSummary } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { useConnectionsStore } from "@/lib/connections";
import { type AddressState, aliasOf, looksLikeProduction, withAddress } from "./addresses";

export interface MigrationEntry {
  id: string;
  title: string;
  user: string;
  alias: string | null;
  address: string | null;
  profile: ExportedConnection;
}

export interface MigrationExport {
  entries: MigrationEntry[];
  known: number;
  errors: string[];
}

function databaseOf(connectionString: string, database: string): string {
  if (database) return database;
  try {
    return new URL(connectionString).searchParams.get("sid") ?? "";
  } catch {
    return "";
  }
}

export function migrationEntry(profile: ExportedConnection): MigrationEntry {
  const summary = connectionSummary(profile.connectionString, profile.kind);
  const alias = profile.kind === "oracle" ? aliasOf(profile.connectionString) : null;
  const prefix = `${summary.user}@`;
  return {
    id: profile.id,
    title: profile.name.startsWith(prefix) ? profile.name.slice(prefix.length) : profile.name,
    user: summary.user,
    alias,
    address: alias
      ? null
      : `${summary.host}${summary.port ? `:${summary.port}` : ""}/${databaseOf(profile.connectionString, summary.database)}`,
    profile,
  };
}

function sameTarget({ profile, user, alias, address }: MigrationEntry, stored: string): boolean {
  if (alias && profile.name === `${user}@${alias}`) return true;
  const known = connectionSummary(stored, "oracle");
  if (known.user.toLowerCase() !== user.toLowerCase()) return false;
  if (!alias)
    return `${known.host}:${known.port}/${databaseOf(stored, known.database)}` === address;
  try {
    return new URL(stored).hostname.toLowerCase() === alias.toLowerCase();
  } catch {
    return false;
  }
}

export function readMigrationExport(text: string, existing: SavedConnection[]): MigrationExport {
  const parsed = parseConnectionImport(text, existing);
  if (parsed.source === "l8db") throw new Error("Das ist kein Export aus Toad oder SQL Developer.");
  const byName = new Map<string, string>(
    existing.filter((c) => c.kind === "oracle").map((c) => [c.name, c.connectionString]),
  );
  const entries: MigrationEntry[] = [];
  const errors: string[] = [];
  let known = 0;
  for (const { profile, error } of parsed.candidates) {
    if (!profile) errors.push(error ?? "Unlesbarer Eintrag");
    else {
      const entry = migrationEntry(profile);
      const renamed = `${profile.name} (${entry.alias ?? entry.address})`;
      const name = [profile.name, renamed].find((candidate) => {
        const stored = byName.get(candidate);
        return stored === undefined || sameTarget(entry, stored);
      });
      if (!name) errors.push(`${renamed} gibt es schon mit einer anderen Adresse.`);
      else if (byName.has(name)) known += 1;
      else {
        byName.set(name, profile.connectionString);
        entries.push(name === profile.name ? entry : migrationEntry({ ...profile, name }));
      }
    }
  }
  if (!entries.length && !known)
    throw new Error(errors[0] ?? "Die Datei enthält keine Verbindungen.");
  return { entries, known, errors };
}

export function suggestProduction(entries: MigrationEntry[], addresses: AddressState): Set<string> {
  return new Set(
    entries
      .filter(({ title, alias, address }) =>
        looksLikeProduction(
          `${title} ${address ?? (alias && addresses.found[alias.toLowerCase()]?.address) ?? ""}`,
        ),
      )
      .map((entry) => entry.id),
  );
}

export function addNewSuggestions(
  production: Set<string>,
  before: Set<string>,
  after: Set<string>,
): Set<string> {
  return new Set([...production, ...[...after].filter((id) => !before.has(id))]);
}

export function saveMigration(
  entries: MigrationEntry[],
  addresses: AddressState,
  production: Set<string>,
): void {
  const candidates = entries.map((entry, index) => ({
    index,
    label: entry.title,
    error: null,
    duplicateOf: null,
    profile: {
      ...withAddress(entry.profile, addresses.found),
      environment: production.has(entry.id) ? ("production" as const) : null,
    },
  }));
  const selected = new Set(candidates.map((candidate) => candidate.index));
  useConnectionsStore.getState().addImported(resolveImport(candidates, selected, "skip"));
}

export function markProduction(ids: Set<string>): void {
  useConnectionsStore.setState((state) => ({
    connections: state.connections.map((connection) =>
      ids.has(connection.id) ? { ...connection, environment: "production" } : connection,
    ),
  }));
}
