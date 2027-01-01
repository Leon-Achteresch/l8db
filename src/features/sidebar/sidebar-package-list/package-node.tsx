import { ChevronRightIcon, PackageIcon } from "lucide-react";
import { memo, useState } from "react";
import { CopyAsMenu } from "@/components/copy-as-menu";
import { ObjectTimesMenuFooter } from "@/components/object-times-menu-footer";
import { ToolsMenu } from "@/components/tools-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SidebarMenuButton, SidebarMenuItem, SidebarMenuSub } from "@/components/ui/sidebar";
import { CompareObjectMenuItem } from "@/features/sidebar/compare-object-menu-item";
import { InvalidMarker } from "@/features/sidebar/invalid-marker";
import { copyNameActions } from "@/lib/clipboard";
import { formatMenuShortcut, MENU_KEYS, menuKeyHandler } from "@/lib/hotkeys";
import { middleClick } from "@/lib/middle-click";
import { PACKAGE_TYPES } from "@/lib/object-times";
import type { PackagePart } from "@/lib/plsql";
import { onPress } from "@/lib/press";
import { PackageMatchingMembers } from "./package-matching-members";
import { PartNode } from "./part-node";

export type DropKind = "package" | "body";

interface PackageNodeProps {
  schema: string;
  name: string;
  matchingMembers?: string[];
  invalid: boolean;
  canCopy: boolean;
  canCompile: boolean;
  hasTarget: boolean;
  onOpen: (schema: string, name: string, part?: PackagePart) => void;
  onOpenBackground: (schema: string, name: string) => void;
  onOpenInEditor: (schema: string, name: string) => void;
  onCopy: (schema: string, name: string) => void;
  onCompile: (schema: string, name: string, part: PackagePart) => void;
  onDrop: (schema: string, name: string, kind: DropKind) => void;
}

export const PackageNode = memo(function PackageNode({
  schema,
  name,
  matchingMembers,
  invalid,
  canCopy,
  canCompile,
  hasTarget,
  onOpen,
  onOpenBackground,
  onOpenInEditor,
  onCopy,
  onCompile,
  onDrop,
}: PackageNodeProps) {
  const [open, setOpen] = useState(false);
  const label = `${schema}.${name}`;

  return (
    <SidebarMenuItem>
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          onKeyDown={menuKeyHandler({
            newQuery: () => onOpenInEditor(schema, name),
            ...copyNameActions(name, label),
            drop: () => onDrop(schema, name, "package"),
          })}
        >
          <SidebarMenuButton
            onKeyDown={(event) => {
              if (event.key !== (open ? "ArrowLeft" : "ArrowRight")) return;
              event.preventDefault();
              setOpen(!open);
            }}
            {...onPress(() => onOpen(schema, name))}
            {...middleClick(hasTarget ? undefined : () => onOpenBackground(schema, name))}
          >
            <ChevronRightIcon
              aria-expanded={open}
              className={open ? "rotate-90 transition-transform" : "transition-transform"}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(!open);
              }}
            />
            <PackageIcon className="text-muted-foreground" />
            <span className="truncate">{name}</span>
            {invalid ? <InvalidMarker /> : null}
          </SidebarMenuButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => onOpen(schema, name)}>
            Öffnen
            <ContextMenuShortcut>{formatMenuShortcut(MENU_KEYS.open)}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onOpen(schema, name, "spec")}>
            Spec öffnen
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onOpen(schema, name, "body")}>
            Body öffnen
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onOpenInEditor(schema, name)}>
            Neue Abfrage für {name}
            <ContextMenuShortcut>{formatMenuShortcut(MENU_KEYS.newQuery)}</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuSeparator />
          <CopyAsMenu name={name} qualifiedName={label} shortcuts />
          <ContextMenuSeparator />
          {canCompile ? (
            <>
              <ContextMenuItem onSelect={() => onCompile(schema, name, "spec")}>
                Spec kompilieren
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => onCompile(schema, name, "body")}>
                Body kompilieren
              </ContextMenuItem>
            </>
          ) : null}
          <ToolsMenu>
            <CompareObjectMenuItem schema={schema} name={name} objectType="package" />
            {canCopy ? (
              <ContextMenuItem onSelect={() => onCopy(schema, name)}>
                In anderem Schema erstellen…
              </ContextMenuItem>
            ) : null}
          </ToolsMenu>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={() => onDrop(schema, name, "body")}>
            Body löschen…
          </ContextMenuItem>
          <ContextMenuItem variant="destructive" onSelect={() => onDrop(schema, name, "package")}>
            Package löschen…
            <ContextMenuShortcut>{formatMenuShortcut(MENU_KEYS.drop)}</ContextMenuShortcut>
          </ContextMenuItem>
          <ObjectTimesMenuFooter schema={schema} name={name} types={PACKAGE_TYPES} />
        </ContextMenuContent>
      </ContextMenu>
      {matchingMembers?.length ? (
        <PackageMatchingMembers schema={schema} name={name} members={matchingMembers} />
      ) : null}
      {open ? (
        <SidebarMenuSub>
          <PartNode schema={schema} name={name} part="spec" title="Spec" />
          <PartNode schema={schema} name={name} part="body" title="Body" />
        </SidebarMenuSub>
      ) : null}
    </SidebarMenuItem>
  );
});
