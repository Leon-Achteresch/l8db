import { SquareArrowOutUpRightIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { tabLabel } from "@/lib/tab-navigation";
import { popOutTab, returnTab } from "@/lib/tab-windows";
import { type Tab, tabKey } from "@/lib/table-tabs";

const failed = (error: unknown) => toast.error(`Fenster: ${String(error)}`);

export function PoppedOutTabView({ tab }: { tab: Tab }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <SquareArrowOutUpRightIcon className="size-8 text-muted-foreground" strokeWidth={1.5} />
      <p className="max-w-sm truncate text-sm font-medium">{tabLabel(tab)}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void popOutTab(tab).catch(failed)}>
          Fenster zeigen
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void returnTab(tabKey(tab)).catch(failed)}>
          Hierher zurückholen
        </Button>
      </div>
    </div>
  );
}
