import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Suspense, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { lazy } from "@/lib/lazy";
import { scrollBehavior } from "@/lib/scroll-behavior";

const AppwriteView = lazy(() =>
  import("./appwrite-view").then((module) => ({ default: module.AppwriteView })),
);
const ConvexView = lazy(() =>
  import("./convex-view").then((module) => ({ default: module.ConvexView })),
);
const FirebaseView = lazy(() =>
  import("./firebase-view").then((module) => ({ default: module.FirebaseView })),
);
const PocketBaseView = lazy(() =>
  import("./pocketbase-view").then((module) => ({ default: module.PocketBaseView })),
);
const SupabaseView = lazy(() =>
  import("./supabase-view").then((module) => ({ default: module.SupabaseView })),
);

const route = getRouteApi("/baas");

export function BaasView() {
  const { provider, id, section } = route.useSearch();

  useEffect(() => {
    if (!section) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const target = document.querySelector(`[data-baas-section~="${section}"]`);
      if (target) target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
      if (target || Date.now() - started > 8000) clearInterval(timer);
    }, 200);
    return () => clearInterval(timer);
  }, [section]);

  return (
    <main className="group/baas h-full min-h-0 flex-1 overflow-auto bg-background has-[[data-baas-studio]]:overflow-hidden has-[[data-baas-studio]]:bg-transparent">
      <div className="mx-auto max-w-[1400px] px-6 pt-8 pb-6 group-has-[[data-baas-studio]]/baas:hidden lg:px-9">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/connections">
            <ArrowLeft className="size-3.5" />
            Verbindungen
          </Link>
        </Button>
      </div>
      <Suspense fallback={null}>
        {provider === "supabase" ? (
          <SupabaseView key={id} initialId={id} />
        ) : provider === "appwrite" ? (
          <AppwriteView key={id} initialId={id} />
        ) : provider === "pocketbase" ? (
          <PocketBaseView key={id} initialId={id} />
        ) : provider === "convex" ? (
          <ConvexView key={id} initialId={id} />
        ) : (
          <FirebaseView key={id} initialId={id} />
        )}
      </Suspense>
    </main>
  );
}
