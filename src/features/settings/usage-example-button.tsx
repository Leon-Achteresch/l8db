import { Eye } from "lucide-react";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { lazy } from "@/lib/lazy";

const UsageConsentDialog = lazy(() =>
  import("@/features/usage-consent/usage-consent-dialog").then(({ UsageConsentDialog }) => ({
    default: UsageConsentDialog,
  })),
);

export function UsageExampleButton() {
  const [open, setOpen] = useState<boolean | null>(null);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <Eye className="size-3.5" />
        <span>Beispiel</span>
      </Button>
      {open !== null && (
        <Suspense fallback={null}>
          <UsageConsentDialog open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  );
}
