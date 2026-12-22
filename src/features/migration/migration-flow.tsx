import { useMemo, useRef, useState } from "react";
import { toExportedConnection } from "@/lib/connection-export";
import { useConnectionsStore } from "@/lib/connections";
import { oracleTnsFiles, type TnsFile } from "@/lib/db";
import { useHotkeysStore } from "@/lib/hotkeys";
import {
  type AddressState,
  aliasKey,
  EMPTY_ADDRESSES,
  missingAliases,
  startAddresses,
} from "@/lib/migration/addresses";
import {
  addNewSuggestions,
  type MigrationExport,
  markProduction,
  migrationEntry,
  readMigrationExport,
  saveMigration,
  suggestProduction,
} from "@/lib/migration/import";
import { type MigrationTool, migrationTool } from "@/lib/migration/tools";
import { loadProviders } from "@/lib/providers";
import { MigrationAddresses } from "./migration-addresses";
import { MigrationDone } from "./migration-done";
import { MigrationProduction } from "./migration-production";
import { MigrationStart } from "./migration-start";
import { oracleClientReady, useOracleClient } from "./use-oracle-client";

interface Props {
  tool?: MigrationTool;
  applyKeys?: boolean;
  continueLabel: string;
  onFinish: (connectionId: string | null) => void;
}

type Page = "start" | "addresses" | "production" | "done";

const NOTHING: MigrationExport = { entries: [], known: 0, errors: [] };

export function MigrationFlow({ tool: fixedTool, applyKeys, continueLabel, onFinish }: Props) {
  const [pickedTool, setPickedTool] = useState<MigrationTool>("toad");
  const tool = fixedTool ?? pickedTool;
  const [page, setPage] = useState<Page>("start");
  const [data, setData] = useState<MigrationExport>(NOTHING);
  const [files, setFiles] = useState<TnsFile[]>([]);
  const [addresses, setAddresses] = useState<AddressState>(EMPTY_ADDRESSES);
  const [production, setProduction] = useState<Set<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  const external = !migrationTool(tool).steps;
  const before = useRef<Set<string>>(new Set());
  const suggested = useRef<Set<string>>(new Set());
  const client = useOracleClient();
  const { entries } = data;
  const aliases = useMemo(
    () => [...new Set(entries.flatMap(({ alias }) => (alias ? [alias] : [])))],
    [entries],
  );

  const chooseTool = (next: MigrationTool) => {
    before.current = new Set(useConnectionsStore.getState().connections.map(({ id }) => id));
    setPickedTool(next);
  };

  const readText = async (text: string) => {
    const next = readMigrationExport(text, useConnectionsStore.getState().connections);
    setData(next);
    if (!next.entries.length) return setPage("done");
    const names = [...new Set(next.entries.flatMap(({ alias }) => (alias ? [alias] : [])))];
    const [found] = await Promise.all([
      names.length ? oracleTnsFiles().catch(() => []) : [],
      loadProviders(),
    ]);
    const start = startAddresses(names, found);
    setFiles(found);
    setAddresses(start);
    suggested.current = suggestProduction(next.entries, start);
    setProduction(suggested.current);
    setPage(
      missingAliases(start, names).length ||
        Object.keys(start.conflicts).length ||
        !oracleClientReady()
        ? "addresses"
        : "production",
    );
  };

  const closeExternal = () => {
    const added = useConnectionsStore
      .getState()
      .connections.filter(({ id }) => !before.current.has(id));
    if (!added.length) return setAttempt((count) => count + 1);
    const next = added.map((connection) => migrationEntry(toExportedConnection(connection)));
    setData({ ...NOTHING, entries: next });
    setProduction(suggestProduction(next, EMPTY_ADDRESSES));
    setPage("production");
  };

  const leaveAddresses = () => {
    const next = suggestProduction(entries, addresses);
    setProduction(addNewSuggestions(production, suggested.current, next));
    suggested.current = next;
    setPage("production");
  };

  const confirm = () => {
    if (external) markProduction(production);
    else saveMigration(entries, addresses, production);
    const { keys } = migrationTool(tool);
    if (applyKeys && keys) useHotkeysStore.getState().applyProfile(keys);
    setPage("done");
  };

  if (page === "start")
    return (
      <MigrationStart
        key={attempt}
        tool={tool}
        onToolChange={fixedTool ? undefined : chooseTool}
        onText={readText}
        onExternalClose={closeExternal}
        onSkip={fixedTool ? undefined : () => onFinish(null)}
      />
    );
  if (page === "addresses")
    return (
      <MigrationAddresses
        entries={entries}
        aliases={aliases}
        files={files}
        state={addresses}
        client={client}
        onChange={setAddresses}
        onBack={() => setPage("start")}
        onNext={leaveAddresses}
      />
    );
  if (page === "production")
    return (
      <MigrationProduction
        entries={entries}
        production={production}
        source={addresses.file?.path ?? null}
        onChange={setProduction}
        onAddresses={() => setPage("addresses")}
        onBack={external ? undefined : () => setPage("start")}
        onNext={confirm}
      />
    );
  const first =
    entries.find(
      ({ id, alias }) => !production.has(id) && (!alias || addresses.found[aliasKey(alias)]),
    ) ?? null;
  return (
    <MigrationDone
      tool={tool}
      count={entries.length}
      production={production.size}
      known={data.known}
      missing={entries.filter(({ alias }) => alias && !addresses.found[aliasKey(alias)]).length}
      errors={data.errors}
      oracle={entries.flatMap(({ id, profile }) => (profile.kind === "oracle" ? [id] : []))}
      first={first}
      continueLabel={continueLabel}
      onFinish={onFinish}
    />
  );
}
