import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { NewBadge } from "@/components/new-badge";
import { SidebarObjectTabs } from "@/features/sidebar/sidebar-object-tabs";
import type { SavedConnection } from "@/lib/connections";
import { supabaseStudioCapabilities } from "@/lib/db";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { cn } from "@/lib/utils";
import { baasStudioOf, baasWorkspaceTabs } from "./baas-database";
import { useBaasConnections } from "./use-baas-connections";

export function BaasWorkspaceTabs({
  connection,
  className,
}: {
  connection: SavedConnection;
  className?: string;
}) {
  const navigate = useNavigate();
  const baas = useBaasConnections(connection.kind === "convex" ? "convex" : "supabase", 60_000);
  const studio = useMemo(() => baasStudioOf(connection, baas), [connection, baas]);
  const reference = studio?.provider === "supabase" ? studio.id : null;
  const capabilities = useQuery({
    queryKey: ["supabase", reference, "studio-capabilities"],
    queryFn: () => supabaseStudioCapabilities(reference ?? ""),
    enabled: reference !== null,
    staleTime: 60_000,
  });
  const sql = useRouterSelect((state) => state.location.pathname.startsWith("/query"));
  const feature = useNewFeatureVisibility<HTMLElement>("sidebar.studio");
  if (!studio) return null;
  const home = reference === null ? "data" : "tables";

  return (
    <nav
      ref={feature.ref}
      aria-label={reference === null ? "Convex Studio" : "Supabase Studio"}
      className={cn("relative shrink-0 px-2", className)}
    >
      <SidebarObjectTabs
        tabs={baasWorkspaceTabs(studio.provider, capabilities)}
        value={reference !== null && sql ? "sql" : home}
        onValueChange={(id) =>
          id === home
            ? navigate({ to: "/" })
            : id === "sql"
              ? navigate({ to: "/query" })
              : navigate({ to: "/baas", search: { ...studio, studio: id } })
        }
      />
      {feature.isNew && <NewBadge className="absolute top-0 right-1 px-1 text-[8px]" />}
    </nav>
  );
}
