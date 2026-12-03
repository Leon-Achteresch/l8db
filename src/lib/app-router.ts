import type { router } from "@/router";

type AppRouter = typeof router;

let current: AppRouter | null = null;

export function setAppRouter(next: AppRouter) {
  current = next;
}

export function appRouter(): AppRouter | null {
  return current;
}

export function warmQueryEditor() {
  if (!current) return;
  for (const id of ["/_app/_workspace/query", "/_app/_workspace/query/$id"] as const)
    void current.loadRouteChunk(current.routesById[id])?.catch(() => undefined);
}
