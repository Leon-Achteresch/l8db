import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { convexStudioFunctionsList } from "@/lib/db/convex-studio-functions";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { BaasSectionHeader } from "../../baas-section-header";
import { BaasSidebarPortal } from "../../baas-sidebar-portal";
import type { ConvexStudioSectionProps } from "../convex-studio-sections";
import { ConvexComponentsList } from "./convex-components-list";
import { ConvexFunctionDetail } from "./convex-function-detail";
import { ConvexFunctionTree } from "./convex-function-tree";
import { ConvexHttpTester } from "./convex-http-tester";

export function ConvexFunctionsSection({ deployment }: ConvexStudioSectionProps) {
  const feature = useNewFeatureVisibility<HTMLHeadingElement>("baas.convex.studio.functions");
  const target = useMemo(
    () => ({
      id: deployment.profileId,
      projectId: deployment.projectId,
      deploymentName: deployment.deploymentName,
    }),
    [deployment.profileId, deployment.projectId, deployment.deploymentName],
  );
  const deploymentKey = `${target.id}:${target.projectId}:${target.deploymentName}`;
  const catalog = useQuery({
    queryKey: ["convex", target.id, "functions", deploymentKey, "functions"],
    queryFn: () => convexStudioFunctionsList(target),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState("functions");
  const modules = catalog.data?.modules ?? [];
  const current = modules
    .flatMap((module) => module.functions.map((fn) => ({ module, fn })))
    .find(({ module, fn }, index) =>
      selected ? `${module.componentPath}|${fn.identifier}` === selected : index === 0,
    );
  const active = current ? `${current.module.componentPath}|${current.fn.identifier}` : null;
  const components = catalog.data?.components ?? [];
  const hasComponents = components.some((component) => component.path !== "");

  return (
    <div className="space-y-4">
      <BaasSectionHeader
        title="Funktionen"
        titleRef={feature.ref}
        isNew={feature.isNew}
        description="Queries, Mutationen, Aktionen und HTTP-Aktionen ansehen, als Admin ausführen und auswerten."
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={catalog.isFetching}
              onClick={() => void catalog.refetch()}
            >
              <RefreshCw className="size-3.5" />
              Neu laden
            </Button>
          </>
        }
      />
      <AnimatePresence initial={false}>
        {catalog.isError && (
          <motion.p
            key="presence"
            {...appear("drop")}
            role="alert"
            className="text-xs text-destructive"
          >
            {String(catalog.error)}
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {catalog.data?.truncated && (
          <motion.p key="presence" {...appear("rise")} className="text-xs text-amber-600">
            Liste auf 5000 Funktionen begrenzt.
          </motion.p>
        )}
      </AnimatePresence>
      <BaasSidebarPortal>
        <ConvexFunctionTree
          modules={modules}
          loading={catalog.isLoading}
          selected={active}
          onSelect={(id) => {
            setSelected(id);
            setTab("functions");
          }}
        />
      </BaasSidebarPortal>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="functions">Funktionen</TabsTrigger>
          <TabsTrigger value="http">
            HTTP-Aktionen
            {catalog.data && ` (${catalog.data.httpRoutes.length})`}
          </TabsTrigger>
          {hasComponents && <TabsTrigger value="components">Komponenten</TabsTrigger>}
        </TabsList>
        <TabsContent value="functions">
          <div>
            {current ? (
              <ConvexFunctionDetail
                key={active}
                target={target}
                deploymentKey={deploymentKey}
                module={current.module}
                fn={current.fn}
              />
            ) : (
              !catalog.isLoading && (
                <p className="rounded-xl bg-muted/30 p-6 text-center text-xs text-muted-foreground">
                  Noch keine Funktionen deployt.
                </p>
              )
            )}
          </div>
        </TabsContent>
        <TabsContent value="http">
          <ConvexHttpTester
            target={target}
            routes={catalog.data?.httpRoutes ?? []}
            siteUrl={catalog.data?.siteUrl ?? null}
          />
        </TabsContent>
        {hasComponents && (
          <TabsContent value="components">
            <ConvexComponentsList components={components} modules={modules} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
