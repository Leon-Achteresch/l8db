import { CheckIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDashboardsStore } from "@/lib/dashboards";
import { useDashboardChoiceStore } from "@/lib/dashboards/choice";
import { router } from "@/router";
import { DashboardChoicePreview } from "./dashboard-choice-preview";

export function DashboardChoiceDialog() {
  const request = useDashboardChoiceStore((s) => s.request);
  const answer = useDashboardChoiceStore((s) => s.answer);
  const loaded = useDashboardsStore((s) => {
    const ids = new Set(s.dashboards.map((d) => d.mcpId));
    return request?.variants.map((variant) => ids.has(variant.id)).join() ?? "";
  });
  if (!request) return null;
  const pick = (index: number | null) => {
    const variant = index === null ? null : request.variants[index];
    void answer(index).catch((error) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );
    if (!variant) return;
    const chosen = useDashboardsStore.getState().dashboards.find((d) => d.mcpId === variant.id);
    if (!chosen) return;
    useDashboardsStore.getState().setActive(request.connectionId, chosen.id);
    void router.navigate({ to: "/dashboard" });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && pick(null)}>
      <DialogContent className="w-[min(1200px,calc(100vw-2rem))] max-w-none sm:max-w-none">
        <DialogHeader>
          <DialogTitle>{request.question}</DialogTitle>
          <DialogDescription className="sr-only">Zwei Ansichten der KI</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-2">
          {request.variants.map((variant, index) => (
            <div
              key={variant.id}
              className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/40 p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    {String.fromCharCode(65 + index)} · {variant.label}
                  </div>
                  {variant.description && (
                    <p className="mt-0.5 text-xs text-muted-foreground">{variant.description}</p>
                  )}
                </div>
                <Button
                  size="sm"
                  disabled={loaded.split(",")[index] !== "true"}
                  onClick={() => pick(index)}
                >
                  <CheckIcon />
                  Nehmen
                </Button>
              </div>
              <div className="h-[420px] overflow-hidden rounded-lg">
                <DashboardChoicePreview mcpId={variant.id} />
              </div>
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => pick(null)}>
            Keine von beiden
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
