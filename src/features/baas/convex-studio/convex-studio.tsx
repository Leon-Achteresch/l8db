import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { InlineError } from "@/components/motion/inline-error";
import { convexDeployments } from "@/lib/db";
import { convexDataTables } from "@/lib/db/convex-studio-data";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { BaasStudioFrame } from "../baas-studio-frame";
import { CONVEX_STUDIO_SECTIONS, type ConvexStudioDeployment } from "./convex-studio-sections";
import { dataKey, tableScope } from "./data/convex-data-utils";
import { useConvexWorkspace } from "./use-convex-workspace";

const route = getRouteApi("/baas");
const ENVIRONMENTS: Record<string, { label: string; className: string }> = {
  prod: { label: "Produktion", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  dev: {
    label: "Entwicklung",
    className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  },
  preview: { label: "Preview", className: "bg-sky-500/15 text-sky-600 dark:text-sky-400" },
};

export function ConvexStudio({
  deployment,
  header,
  footer,
}: {
  deployment: ConvexStudioDeployment;
  header: ReactNode;
  footer: ReactNode;
}) {
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const feature = useNewFeatureVisibility<HTMLElement>("baas.convex.studio");
  const active =
    CONVEX_STUDIO_SECTIONS.find((section) => section.id === search.studio && section.component) ??
    CONVEX_STUDIO_SECTIONS[0];
  const Section = active.component;
  const deployments = useQuery({
    queryKey: ["convex", deployment.profileId, "deployments", deployment.projectId],
    queryFn: () => convexDeployments(deployment.profileId, deployment.projectId),
    enabled: !deployment.selfHosted,
    staleTime: 60_000,
  });
  const environment =
    ENVIRONMENTS[
      deployments.data?.find((item) => item.name === deployment.deploymentName)?.deploymentType ??
        ""
    ];
  const workspace = useConvexWorkspace(deployment);

  return (
    <BaasStudioFrame
      label="Convex Studio"
      navRef={feature.ref}
      isNew={feature.isNew}
      header={header}
      footer={footer}
      details={
        <>
          {deployment.title}
          {environment ? (
            <span
              className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${environment.className}`}
            >
              {environment.label}
            </span>
          ) : (
            ` · ${deployment.selfHosted ? "Selbst gehostet" : "Convex Cloud"}`
          )}
        </>
      }
      tabs={CONVEX_STUDIO_SECTIONS.map((section) => ({
        value: section.id,
        label: section.label,
        icon: section.icon,
        featureScope: `baas.convex.studio.${section.id}`,
      }))}
      value={active.id}
      paletteKey={`convex:${tableScope(deployment)}`}
      paletteTables={{
        load: async () =>
          (
            await queryClient.fetchQuery({
              queryKey: [...dataKey(deployment), "tables"],
              queryFn: () => convexDataTables(deployment),
              staleTime: 30_000,
            })
          ).tables.map((table) => ({ name: table.name })),
        open: (table) => workspace.open({ name: table.name }),
      }}
      onValueChange={async (id) => {
        if (id === "data") return workspace.open("home");
        await navigate({ to: "/baas", search: { ...search, studio: id } });
      }}
    >
      <InlineError className="shrink-0 px-5 pt-4 text-sm text-destructive">
        {workspace.error}
      </InlineError>
      {Section && (
        <Section
          key={`${deployment.profileId}:${deployment.deploymentName}:${active.id}`}
          deployment={deployment}
        />
      )}
    </BaasStudioFrame>
  );
}
