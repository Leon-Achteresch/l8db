import { Pencil, Play, Plug, Search, ShieldAlert } from "lucide-react";
import { McpGuideCard } from "@/features/mcp/mcp-guide-card";
import { McpGuideTarget } from "@/features/mcp/mcp-guide-target";

export function McpGuideApprove() {
  return (
    <ol className="grid gap-2 sm:grid-cols-2">
      <McpGuideCard number={1} title="Links auf „Integrationen“">
        <span className="flex items-center gap-2 px-2.5 text-muted-foreground">
          <Pencil className="size-3.5" />
          Neuer Dialog
        </span>
        <McpGuideTarget>
          <Plug className="size-3.5" />
          Integrationen
        </McpGuideTarget>
      </McpGuideCard>
      <McpGuideCard number={2} title="„l8db“ suchen und anklicken">
        <span className="flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5">
          <Search className="size-3.5 text-muted-foreground" />
          l8db
        </span>
        <McpGuideTarget className="w-full">
          l8db
          <span className="font-normal text-amber-600 dark:text-amber-400">
            Noch nicht freigegeben
          </span>
        </McpGuideTarget>
      </McpGuideCard>
      <McpGuideCard number={3} title="„Prüfen und freigeben“, dann „Hinzufügen“">
        <span className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
          <ShieldAlert className="size-3.5" />
          Noch nicht freigegeben
        </span>
        <span className="flex items-center gap-5">
          <McpGuideTarget>Prüfen und freigeben</McpGuideTarget>
          <McpGuideTarget>Hinzufügen</McpGuideTarget>
        </span>
      </McpGuideCard>
      <McpGuideCard number={4} title="Auf „Starten“">
        <McpGuideTarget>
          <Play className="size-3.5" />
          Starten
        </McpGuideTarget>
      </McpGuideCard>
    </ol>
  );
}
