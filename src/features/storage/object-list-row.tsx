import { FileIcon, FolderIcon } from "lucide-react";
import { type KeyboardEvent, memo, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { formatBytes } from "@/lib/backup";
import { cn } from "@/lib/utils";
import { ObjectRowMenu, type RowActions } from "./object-row-menu";
import { storageClassLabel } from "./storage-risks";
import type { BrowserMode, BrowserRow } from "./use-object-listing";
import { formatDate } from "./use-storage-connection";

export type SelectModifiers = { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean };

export interface RowHandlers {
  actions: RowActions;
  focus: (index: number) => void;
  select: (row: BrowserRow, index: number, event: SelectModifiers) => void;
  toggle: (row: BrowserRow) => void;
  keyDown: (row: BrowserRow, index: number, event: KeyboardEvent) => void;
}

interface Props {
  bucket: string;
  row: BrowserRow;
  index: number;
  mode: BrowserMode;
  selected: boolean;
  tabbable: boolean;
  targets: BrowserRow[] | null;
  readOnly: boolean;
  handlers: RefObject<RowHandlers>;
}

export const ObjectListRow = memo(function ObjectListRow({
  bucket,
  row,
  index,
  mode,
  selected,
  tabbable,
  targets,
  readOnly,
  handlers,
}: Props) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <tr
          data-key={row.key}
          data-kind={row.kind}
          data-index={index}
          tabIndex={tabbable ? 0 : -1}
          aria-selected={selected}
          className={cn(
            "cursor-default border-b border-border/50 select-none outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
            selected && "bg-primary/10 hover:bg-primary/15",
            row.deleteMarker && "text-muted-foreground line-through",
          )}
          onClick={(event) => {
            handlers.current.focus(index);
            handlers.current.select(row, index, event);
          }}
          onFocus={() => handlers.current.focus(index)}
          onKeyDown={(event) => handlers.current.keyDown(row, index, event)}
          onDoubleClick={() => handlers.current.actions.open(row)}
          onContextMenu={(event) => {
            if (!selected) handlers.current.select(row, index, event);
          }}
        >
          <td className="px-2 py-1" onClick={(event) => event.stopPropagation()}>
            <Checkbox
              aria-label={`${row.name} auswählen`}
              checked={selected}
              onCheckedChange={() => handlers.current.toggle(row)}
            />
          </td>
          <td className="max-w-0 px-2 py-1">
            <span className="flex min-w-0 items-center gap-2">
              {row.kind === "folder" ? (
                <FolderIcon className="size-4 shrink-0 text-amber-500" />
              ) : (
                <FileIcon className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate" title={row.key}>
                {row.name || row.key}
              </span>
            </span>
          </td>
          {mode === "versions" && (
            <td className="px-2 py-1 text-xs">
              {row.versionId ? (
                <span className="flex items-center gap-1.5">
                  <span className="max-w-32 truncate font-mono" title={row.versionId}>
                    {row.versionId}
                  </span>
                  {row.isLatest && <Badge variant="secondary">aktuell</Badge>}
                  {row.deleteMarker && <Badge variant="outline">Delete-Marker</Badge>}
                </span>
              ) : null}
            </td>
          )}
          <td className="px-2 py-1 text-right text-xs tabular-nums text-muted-foreground">
            {row.size === null ? "" : formatBytes(row.size)}
          </td>
          <td className="px-2 py-1 text-xs text-muted-foreground">
            {row.lastModified ? formatDate(row.lastModified) : ""}
          </td>
          <td className="px-2 py-1 text-xs text-muted-foreground">
            {row.storageClass ? storageClassLabel(row.storageClass) : ""}
          </td>
        </tr>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ObjectRowMenu
          bucket={bucket}
          row={row}
          targets={targets ?? [row]}
          readOnly={readOnly}
          handlers={handlers}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
});
