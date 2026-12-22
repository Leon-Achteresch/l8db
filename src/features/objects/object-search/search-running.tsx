import { useState } from "react";
import { Elapsed } from "@/components/elapsed";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function SearchRunning({ onCancel }: { onCancel: () => void }) {
  const [since] = useState(() => Date.now());
  return (
    <div role="status" className="flex flex-1 items-center justify-center gap-3 py-10 text-sm">
      <Spinner className="size-4" />
      Suche läuft
      <Elapsed since={since} className="text-xs text-muted-foreground" />
      <Button variant="secondary" size="sm" onClick={onCancel}>
        Abbrechen
      </Button>
    </div>
  );
}
