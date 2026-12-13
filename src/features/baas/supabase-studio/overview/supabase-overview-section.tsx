import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Database, ExternalLink, RefreshCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { supabaseStudioSettingsOverviewStats } from "@/lib/db/supabase-studio-settings";
import { studioTablesList } from "@/lib/db/supabase-studio-tables";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { BaasHomeAtlas } from "../../baas-home-atlas";
import { BaasHomeHeader } from "../../baas-home-header";
import { BaasSidebarPortal } from "../../baas-sidebar-portal";
import { SupabaseDatabaseConnectDialog } from "../../supabase-database-connect-dialog";
import { statusLabel } from "../supabase-services";
import type { SupabaseStudioSectionProps } from "../supabase-studio-sections";
import { SupabaseTablesBrowser } from "../tables/supabase-tables-browser";
import { SupabaseTablesOpener } from "../tables/supabase-tables-opener";
import {
  loadRecentTables,
  rememberRecentTable,
  type StudioTableRef,
} from "../tables/supabase-tables-utils";
import { useSupabaseHealth } from "../use-supabase-health";
import { useSupabaseWorkspace } from "../use-supabase-workspace";
import { SupabaseOverviewProtection } from "./supabase-overview-protection";
import { SupabaseSystemMap } from "./supabase-system-map";

const route = getRouteApi("/baas");

export function SupabaseOverviewSection({ project, capabilities }: SupabaseStudioSectionProps) {
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const feature = useNewFeatureVisibility<HTMLHeadingElement>("baas.supabase.studio.overview");
  const apiUrl = project.self_hosted ? project.api_url : null;
  const cloudRef = apiUrl?.match(/^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/)?.[1];
  const workspace = useSupabaseWorkspace(project);
  const database = workspace.database;
  const [connecting, setConnecting] = useState(false);
  const health = useSupabaseHealth(project.reference);
  const statsEnabled = capabilities.sql || capabilities.management;
  const stats = useQuery({
    queryKey: ["supabase", project.reference, "studio-overview-stats"],
    queryFn: () => supabaseStudioSettingsOverviewStats(project.reference),
    enabled: statsEnabled,
  });
  const keyType = capabilities.service_key
    ? "Secret Key"
    : capabilities.data_api
      ? "Publishable Key"
      : "Kein Projekt-Key";
  const errors = [
    ...(health.isError ? [String(health.error)] : []),
    ...(stats.isError ? [String(stats.error)] : []),
    ...(stats.data?.errors ?? []),
  ];

  const [recent] = useState(() => loadRecentTables(project.reference));
  const tables = useQuery({
    queryKey: ["supabase", project.reference, "studio-tables", "list", "public", "", 0],
    queryFn: () => studioTablesList(project.reference, "public", "", 0),
    enabled: capabilities.sql,
    staleTime: 30_000,
  });
  async function openSection(studio: string) {
    if (
      (studio === "tables" || studio === "sql") &&
      (await workspace.open(studio === "sql" ? "sql" : "home"))
    )
      return;
    await navigate({ to: "/baas", search: { ...search, studio } });
  }
  const go = (studio: string) => () => void openSection(studio);

  async function openTable(table: StudioTableRef) {
    if (await workspace.open(table)) return;
    if (!capabilities.sql) rememberRecentTable(project.reference, table);
    void navigate({
      to: "/baas",
      search: {
        ...search,
        studio: "tables",
        table: table.name,
        tableSchema: table.schema,
        tableProject: project.reference,
      },
    });
  }

  return (
    <div className="space-y-10">
      {!database && (capabilities.sql || capabilities.data_api) && (
        <BaasSidebarPortal>
          {capabilities.sql ? (
            <SupabaseTablesBrowser
              reference={project.reference}
              selected={null}
              onSelect={(table) => void openTable(table)}
            />
          ) : (
            <SupabaseTablesOpener
              selected={null}
              recent={recent}
              onSelect={(table) => void openTable(table)}
            />
          )}
        </BaasSidebarPortal>
      )}
      <BaasHomeHeader
        provider="Supabase"
        host={apiUrl ?? project.reference}
        status={
          health.isError
            ? { tone: "danger", label: "Verbindung prüfen" }
            : health.isPending
              ? { tone: "loading", label: "Lädt" }
              : health.data?.every((service) => service.healthy)
                ? {
                    tone: "success",
                    label: project.status ? statusLabel(project.status) : "Verbunden",
                  }
                : { tone: "warning", label: "Gestört" }
        }
        title={project.name}
        titleRef={feature.ref}
        isNew={feature.isNew}
        pending={statsEnabled && stats.isPending}
        counts={
          statsEnabled
            ? [
                { label: "Tabellen", value: stats.data?.table_count, onClick: go("tables") },
                { label: "Nutzer", value: stats.data?.auth_user_count, onClick: go("auth") },
                { label: "Buckets", value: stats.data?.bucket_count, onClick: go("storage") },
                {
                  label: "Funktionen",
                  value: stats.data?.function_count,
                  onClick: go("functions"),
                },
              ]
            : []
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              aria-label="Übersicht aktualisieren"
              disabled={health.isFetching || stats.isFetching}
              onClick={() => {
                void health.refetch();
                if (statsEnabled) void stats.refetch();
                void queryClient.invalidateQueries({
                  queryKey: ["supabase", project.reference, "studio-database", "rls_tables"],
                });
                void queryClient.invalidateQueries({
                  queryKey: ["supabase", project.reference, "studio-tables", "list"],
                });
              }}
            >
              <RefreshCw
                className={`size-3.5 ${health.isFetching || stats.isFetching ? "animate-spin" : ""}`}
              />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void openUrl(
                  apiUrl && !cloudRef
                    ? apiUrl
                    : `https://supabase.com/dashboard/project/${cloudRef ?? project.reference}`,
                )
              }
            >
              {apiUrl && !cloudRef ? "Supabase Studio" : "Supabase-Dashboard"}
              <ExternalLink className="size-3.5" />
            </Button>
            <Button
              size="sm"
              onClick={() => (database ? void workspace.open("home") : setConnecting(true))}
            >
              <Database className="size-3.5" />
              {database ? `${database.name} öffnen` : "Datenbank verbinden"}
            </Button>
          </>
        }
      />

      {capabilities.sql && (
        <BaasHomeAtlas
          tables={tables.data?.tables.map((table) => ({
            schema: table.schema,
            name: table.name,
            rows: table.estimated_rows,
            bytes: null,
            comment: null,
            links: 0,
          }))}
          pending={tables.isPending}
          error={tables.error}
          onOpen={(table) => void openTable({ schema: table.schema, name: table.name })}
        />
      )}

      <section className="rounded-2xl border bg-[radial-gradient(color-mix(in_oklch,var(--border)_70%,transparent)_0.8px,transparent_0.8px)] bg-size-[14px_14px] p-5">
        <SupabaseSystemMap
          project={project}
          capabilities={capabilities}
          health={health.data}
          stats={stats.data}
          keyType={keyType}
          onOpen={(id) => void openSection(id)}
        />
        <AnimatePresence initial={false}>
          {!statsEnabled && (
            <motion.p
              key="presence"
              {...appear("rise")}
              className="mt-4 text-xs text-muted-foreground"
            >
              Kennzahlen benötigen SQL-Zugriff (Secret Key einer selbst gehosteten Instanz) oder
              einen Supabase-Zugangstoken.
            </motion.p>
          )}
        </AnimatePresence>
        {errors.map((error) => (
          <p key={error} role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        ))}
      </section>

      {capabilities.sql && (
        <SupabaseOverviewProtection
          reference={project.reference}
          onOpen={() => void navigate({ to: "/baas", search: { ...search, studio: "policies" } })}
        />
      )}

      <SupabaseDatabaseConnectDialog
        reference={project.reference}
        name={project.name}
        apiUrl={apiUrl}
        open={connecting}
        onOpenChange={setConnecting}
      />
    </div>
  );
}
