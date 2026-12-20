import { useQuery } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, PanelsTopLeft, Play, Server } from "lucide-react";
import { InlineError } from "@/components/motion/inline-error";
import { Button } from "@/components/ui/button";
import { type ConvexProject, convexDeployments } from "@/lib/db";
import { useConvexWorkspace } from "./convex-studio/use-convex-workspace";

const route = getRouteApi("/baas");

export function ConvexProjectView({ id, project }: { id: string; project: ConvexProject }) {
  const search = route.useSearch();
  const navigate = useNavigate();
  const workspace = useConvexWorkspace();
  const deployments = useQuery({
    queryKey: ["convex", id, "deployments", project.id],
    queryFn: () => convexDeployments(id, project.id),
  });
  return (
    <section className="rounded-2xl border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">{project.name}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {project.teamSlug} / {project.slug}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void openUrl(
              `https://dashboard.convex.dev/t/${encodeURIComponent(project.teamSlug)}/${encodeURIComponent(project.slug)}`,
            )
          }
        >
          Dashboard <ExternalLink className="size-3.5" />
        </Button>
      </div>
      {deployments.isPending ? (
        <p className="mt-4 text-xs text-muted-foreground">Deployments werden geladen…</p>
      ) : deployments.isError ? (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {String(deployments.error)}
        </p>
      ) : deployments.data.length === 0 ? (
        <p className="mt-4 text-xs text-muted-foreground">Keine Deployments vorhanden.</p>
      ) : (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {deployments.data.map((deployment) => (
            <div key={deployment.name} className="min-w-0 rounded-xl border bg-background/60 p-3">
              <div className="flex items-center gap-2">
                <Server className="size-3.5 text-muted-foreground" />
                <span className="truncate text-xs font-medium">{deployment.name}</span>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {deployment.deploymentType} · {deployment.region ?? deployment.kind}
                {deployment.isDefault ? " · Standard" : ""}
              </p>
              {deployment.deploymentUrl && (
                <p
                  className="mt-2 truncate font-mono text-[10px] text-muted-foreground"
                  title={deployment.deploymentUrl}
                >
                  {deployment.deploymentUrl}
                </p>
              )}
              {deployment.kind === "cloud" && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() =>
                      void workspace.open("home", {
                        profileId: id,
                        projectId: project.id,
                        deploymentName: deployment.name,
                        title: `${project.name} · ${deployment.deploymentType}`,
                        url: null,
                        selfHosted: false,
                      })
                    }
                  >
                    <Play className="size-3.5" /> Datenbank öffnen
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void navigate({
                        to: "/baas",
                        search: {
                          ...search,
                          id,
                          project: project.id,
                          deployment: deployment.name,
                          studio: undefined,
                        },
                      })
                    }
                  >
                    <PanelsTopLeft className="size-3.5" /> Studio
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <InlineError className="mt-3 text-xs text-destructive">{workspace.error}</InlineError>
    </section>
  );
}
