import { Check } from "lucide-react";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { useHomeLayoutStore } from "@/lib/home-layout";
import { lazy } from "@/lib/lazy";

const HomeGrid = lazy(() => import("../home-grid").then(({ HomeGrid }) => ({ default: HomeGrid })));
const HomeAddWidgetMenu = lazy(() =>
  import("../home-add-widget-menu").then(({ HomeAddWidgetMenu }) => ({
    default: HomeAddWidgetMenu,
  })),
);

export function HomePinboard({
  connectionId,
  editing,
  onDone,
}: {
  connectionId: string;
  editing: boolean;
  onDone: () => void;
}) {
  const hasWidgets = useHomeLayoutStore((state) => Boolean(state.layouts[connectionId]?.length));
  const resetLayout = useHomeLayoutStore((state) => state.resetLayout);
  if (!editing && !hasWidgets) return null;

  return (
    <section aria-labelledby="home-pinboard" className="mt-6">
      <div
        className={
          editing
            ? "sticky top-3 z-20 mb-3 flex items-center justify-between gap-3 rounded-full bg-popover py-1.5 pr-1.5 pl-4 shadow-md"
            : "mb-3"
        }
      >
        <h2 id="home-pinboard" className="text-[13px] font-medium">
          Pinnwand
        </h2>
        {editing && (
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full"
              disabled={!hasWidgets}
              onClick={() => {
                if (window.confirm("Alle Widgets von der Pinnwand dieser Verbindung entfernen?"))
                  resetLayout(connectionId);
              }}
            >
              Leeren
            </Button>
            <Suspense fallback={null}>
              <HomeAddWidgetMenu connectionId={connectionId} />
            </Suspense>
            <Button variant="secondary" size="sm" className="rounded-full" onClick={onDone}>
              <Check className="size-3.5" />
              Fertig
            </Button>
          </div>
        )}
      </div>
      {hasWidgets ? (
        <Suspense fallback={null}>
          <HomeGrid connectionId={connectionId} editing={editing} />
        </Suspense>
      ) : (
        <p className="grid h-28 place-content-center rounded-2xl bg-muted/50 text-[13px] text-muted-foreground">
          Noch nichts angeheftet
        </p>
      )}
    </section>
  );
}
