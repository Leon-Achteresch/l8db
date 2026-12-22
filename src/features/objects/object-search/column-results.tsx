import { useNavigate } from "@tanstack/react-router";
import { EyeIcon, TableIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ColumnMatch } from "@/lib/db";
import { MarkedText } from "./marked-text";

interface ColumnResultsProps {
  matches: ColumnMatch[];
  pattern: RegExp;
  onClose: () => void;
}

export function ColumnResults({ matches, pattern, onClose }: ColumnResultsProps) {
  const navigate = useNavigate();
  return (
    <ScrollArea className="min-h-0 flex-1">
      <ul className="flex flex-col gap-1">
        {matches.map((match) => {
          const Icon = match.object_type === "VIEW" ? EyeIcon : TableIcon;
          return (
            <li key={`${match.schema}.${match.table}.${match.column}`}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                onClick={() => {
                  onClose();
                  void navigate({
                    to: "/tables/$schema/$table",
                    params: { schema: match.schema, table: match.table },
                    search: {
                      type: match.object_type === "VIEW" ? "view" : undefined,
                      column: match.column,
                    },
                  });
                }}
              >
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate font-medium">
                  <MarkedText text={match.column} pattern={pattern} />
                </span>
                <span className="truncate text-muted-foreground">
                  {match.schema}.{match.table}
                </span>
                <Badge variant="outline" className="ml-auto shrink-0">
                  {match.data_type}
                </Badge>
              </button>
            </li>
          );
        })}
      </ul>
    </ScrollArea>
  );
}
