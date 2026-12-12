import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type SupabaseProject, supabaseStudioCapabilities } from "@/lib/db";
import { type StudioTable, studioTablesList } from "@/lib/db/supabase-studio-tables";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { BaasStudioFrame } from "../baas-studio-frame";
import { serviceLabel, statusLabel } from "./supabase-services";
import { SUPABASE_STUDIO_SECTIONS } from "./supabase-studio-sections";
import { useSupabaseHealth } from "./use-supabase-health";
import { useSupabaseWorkspace } from "./use-supabase-workspace";

const route = getRouteApi("/baas");
const PALETTE_TABLE_PAGES = 5;
const SECTION_SERVICE: Record<string, string> = {
  db: "database",
  auth: "auth",
  realtime: "realtime",
  storage: "storage",
};

async function paletteTables(reference: string) {
  const tables: StudioTable[] = [];
  for (let page = 0; page < PALETTE_TABLE_PAGES; page++) {
    const result = await studioTablesList(reference, "", "", tables.length);
    tables.push(...result.tables);
    if (!result.has_more) break;
  }
  return tables;
}

export function SupabaseStudio({
  project,
  header,
  footer,
}: {
  project: SupabaseProject;
  header: ReactNode;
  footer: ReactNode;
}) {
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const feature = useNewFeatureVisibility<HTMLElement>("baas.supabase.studio");
  const capabilities = useQuery({
    queryKey: ["supabase", project.reference, "studio-capabilities"],
    queryFn: () => supabaseStudioCapabilities(project.reference),
  });
  const active =
    SUPABASE_STUDIO_SECTIONS.find(
      (section) =>
        section.id === search.studio &&
        capabilities.data &&
        !section.unavailable(capabilities.data),
    ) ?? SUPABASE_STUDIO_SECTIONS[0];
  const Section = active.component;
  const health = useSupabaseHealth(project.reference);
  const workspace = useSupabaseWorkspace(project);
  const status = (id: string) => {
    const service = health.data?.find((item) => SECTION_SERVICE[item.name] === id);
    return (
      service && {
        healthy: service.healthy,
        label: `${serviceLabel(service.name)}: ${statusLabel(service.status)}`,
      }
    );
  };

  return (
    <BaasStudioFrame
      label="Supabase Studio"
      navRef={feature.ref}
      isNew={feature.isNew}
      header={header}
      footer={footer}
      details={`${project.self_hosted ? (project.api_url ?? "Selbst gehostet") : (project.region ?? "Cloud")} · ${!project.self_hosted ? "Zugangstoken" : project.secret_key ? "Secret Key" : "Publishable Key"}`}
      tabs={SUPABASE_STUDIO_SECTIONS.map((section) => ({
        value: section.id,
        label: section.label,
        status: status(section.id),
        icon: section.icon,
        featureScope: `baas.supabase.studio.${section.id}`,
        disabledReason: capabilities.data
          ? section.unavailable(capabilities.data)
          : capabilities.isError
            ? "Studio konnte nicht geladen werden."
            : "Studio wird geladen…",
      }))}
      value={active.id}
      fullBleed={active.fullBleed}
      sidebarLabel={active.id === "overview" ? "Tabellen" : undefined}
      paletteKey={`supabase:${project.reference}`}
      paletteTables={
        capabilities.data?.sql
          ? {
              load: async () =>
                (
                  await queryClient.fetchQuery({
                    queryKey: ["supabase", project.reference, "studio-tables", "list", "palette"],
                    queryFn: () => paletteTables(project.reference),
                    staleTime: 30_000,
                  })
                ).map((table) => ({ schema: table.schema, name: table.name })),
              open: async (table) => {
                if (await workspace.open({ schema: table.schema ?? "public", name: table.name }))
                  return;
                await navigate({
                  to: "/baas",
                  search: {
                    ...search,
                    studio: "tables",
                    table: table.name,
                    tableSchema: table.schema,
                    tableProject: project.reference,
                  },
                });
              },
            }
          : undefined
      }
      onValueChange={async (id) => {
        if (
          (id === "tables" || id === "sql") &&
          (await workspace.open(id === "sql" ? "sql" : "home"))
        )
          return;
        await navigate({ to: "/baas", search: { ...search, studio: id } });
      }}
    >
      {capabilities.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {String(capabilities.error)}
        </p>
      ) : capabilities.data ? (
        <Section
          key={`${project.reference}:${active.id}`}
          project={project}
          capabilities={capabilities.data}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Studio wird geladen…</p>
      )}
    </BaasStudioFrame>
  );
}
