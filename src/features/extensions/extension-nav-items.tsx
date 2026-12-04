import {
  ActivityIcon,
  BracesIcon,
  DatabaseIcon,
  FileTextIcon,
  FolderOpenIcon,
  KeyRoundIcon,
  ListTreeIcon,
  type LucideIcon,
  PuzzleIcon,
  ScrollTextIcon,
  SearchIcon,
  TerminalIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Tooltip } from "@/components/motion/tooltip";
import { useExtensionHost, useExtensionSnapshot } from "@/lib/extensions/react-context";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  activity: ActivityIcon,
  braces: BracesIcon,
  database: DatabaseIcon,
  "file-text": FileTextIcon,
  "folder-open": FolderOpenIcon,
  "key-round": KeyRoundIcon,
  "list-tree": ListTreeIcon,
  "scroll-text": ScrollTextIcon,
  search: SearchIcon,
  terminal: TerminalIcon,
};

export function ExtensionNavItems() {
  const host = useExtensionHost();
  const items = useExtensionSnapshot((manager) => {
    const commands = manager.commands.list();
    return manager.commands
      .menusFor("navigation")
      .filter((menu) => manager.registry.get(menu.owner).enabled)
      .map((menu) => commands.find((command) => command.id === menu.command))
      .filter((command) => command !== undefined);
  });
  const pathname = useRouterSelect((state) => state.location.pathname);
  if (items.length === 0) return null;
  return (
    <>
      <span aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-border" />
      {items.map((command) => {
        const Icon = (command.icon && ICONS[command.icon]) || PuzzleIcon;
        const active = pathname.startsWith(`/extension-panels/${command.owner}/`);
        return (
          <Tooltip key={command.id} content={command.title} side="right">
            <button
              type="button"
              aria-label={command.title}
              onClick={() =>
                void host
                  .executeCommand(command.id)
                  .catch((error) =>
                    toast.error(error instanceof Error ? error.message : String(error)),
                  )
              }
              className={cn(
                "motion-nav-item relative isolate inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors",
                "hover:bg-sidebar-accent hover:text-foreground",
                active && "bg-sidebar-accent text-foreground ring-1 ring-foreground/5",
              )}
            >
              <Icon className="size-[18px]" strokeWidth={2} />
            </button>
          </Tooltip>
        );
      })}
    </>
  );
}
