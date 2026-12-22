import type { ExportedConnection } from "@/lib/connection-export";
import { oracleConnectString, updateOracleConnectionEndpoint } from "@/lib/connection-url";
import { parseOracleEndpoint } from "@/lib/connection-url/oracle-endpoint";
import type { TnsFile } from "@/lib/db";

export interface FoundAddress {
  address: string;
  descriptor: string | null;
  path: string | null;
}

export interface AddressConflict {
  before: FoundAddress;
  after: FoundAddress;
}

export interface AddressState {
  file: TnsFile | null;
  found: Record<string, FoundAddress>;
  conflicts: Record<string, AddressConflict>;
}

export const EMPTY_ADDRESSES: AddressState = { file: null, found: {}, conflicts: {} };

export function aliasOf(connectionString: string): string | null {
  try {
    const source = oracleConnectString(new URL(connectionString));
    return source && !source.startsWith("(") && !parseOracleEndpoint(source) ? source : null;
  } catch {
    return null;
  }
}

export const aliasKey = (alias: string) => alias.toLowerCase();

type Lookup = (alias: string) => FoundAddress | null;

const lookups = new WeakMap<TnsFile, Lookup>();

function lookup(file: TnsFile): Lookup {
  const known = lookups.get(file);
  if (known) return known;
  const byName = new Map(file.entries.map((entry) => [aliasKey(entry.alias), entry]));
  const suffix = file.domain ? `.${aliasKey(file.domain)}` : "";
  const find: Lookup = (alias) => {
    const key = aliasKey(alias);
    const qualified = key.includes(".") ? key : key + suffix;
    const exact = byName.get(qualified);
    const entry =
      exact ??
      byName.get(key) ??
      (suffix && key.endsWith(suffix) ? byName.get(key.slice(0, -suffix.length)) : undefined);
    if (!entry?.address) return null;
    return {
      address: entry.address,
      descriptor: file.active && exact ? null : entry.descriptor,
      path: file.path,
    };
  };
  lookups.set(file, find);
  return find;
}

const same = (a: FoundAddress, b: FoundAddress) =>
  a.address.toLowerCase() === b.address.toLowerCase();

export function switchFile(state: AddressState, aliases: string[], file: TnsFile): AddressState {
  const find = lookup(file);
  const found = { ...state.found };
  const conflicts = { ...state.conflicts };
  for (const alias of aliases) {
    const key = aliasKey(alias);
    const after = find(alias);
    if (!after) continue;
    delete conflicts[key];
    const before = found[key];
    if (!before) found[key] = after;
    else if (!same(before, after)) conflicts[key] = { before, after };
  }
  return { file, found, conflicts };
}

export function startAddresses(aliases: string[], files: TnsFile[]): AddressState {
  const [first, ...others] = files;
  if (!first) return EMPTY_ADDRESSES;
  const state = switchFile(EMPTY_ADDRESSES, aliases, first);
  const conflicts: AddressState["conflicts"] = {};
  for (const file of others) {
    const find = lookup(file);
    for (const alias of aliases) {
      const key = aliasKey(alias);
      const before = state.found[key];
      const after = before && !conflicts[key] ? find(alias) : null;
      if (after && !same(before, after)) conflicts[key] = { before, after };
    }
  }
  return { ...state, conflicts };
}

export function settleConflicts(
  state: AddressState,
  take: "before" | "after",
  key?: string,
): AddressState {
  const keys = key ? [key] : Object.keys(state.conflicts);
  const found = { ...state.found };
  const conflicts = { ...state.conflicts };
  for (const entry of keys) {
    if (!conflicts[entry]) continue;
    found[entry] = conflicts[entry][take];
    delete conflicts[entry];
  }
  return { ...state, found, conflicts };
}

export function enterAddress(state: AddressState, alias: string, value: string): AddressState {
  const endpoint = parseOracleEndpoint(value);
  if (!endpoint) throw new Error("host:1521/service");
  const address = `${endpoint.host}:${endpoint.port || "1521"}/${endpoint.service}`;
  const conflicts = { ...state.conflicts };
  delete conflicts[aliasKey(alias)];
  return {
    ...state,
    conflicts,
    found: { ...state.found, [aliasKey(alias)]: { address, descriptor: null, path: null } },
  };
}

export function missingAliases(state: AddressState, aliases: string[]): string[] {
  return aliases.filter((alias) => !state.found[aliasKey(alias)]);
}

export function betterFile(
  state: AddressState,
  aliases: string[],
  files: TnsFile[],
): { file: TnsFile; hits: number } | null {
  const missing = missingAliases(state, aliases);
  let best: { file: TnsFile; hits: number } | null = null;
  for (const file of files) {
    if (file.path === state.file?.path) continue;
    const find = lookup(file);
    const hits = missing.filter((alias) => find(alias)).length;
    if (hits > (best?.hits ?? 0)) best = { file, hits };
  }
  return best;
}

export function withAddress(
  profile: ExportedConnection,
  found: Record<string, FoundAddress>,
): ExportedConnection {
  const alias = aliasOf(profile.connectionString);
  const target = alias ? found[aliasKey(alias)] : undefined;
  if (!target) return profile;
  if (target.descriptor) {
    const url = new URL(profile.connectionString);
    url.searchParams.set("connect_string", target.descriptor);
    return { ...profile, connectionString: url.toString() };
  }
  if (target.path) return profile;
  const slash = target.address.lastIndexOf("/");
  return {
    ...profile,
    connectionString: updateOracleConnectionEndpoint(
      profile.connectionString,
      target.address.slice(0, slash),
      target.address.slice(slash + 1),
    ),
  };
}

const PRODUCTION_NAME = /(^|[^a-z])(prod|prd|production|produktion|produktiv|live)([^a-z]|$)/i;

export function looksLikeProduction(name: string): boolean {
  return PRODUCTION_NAME.test(name);
}
