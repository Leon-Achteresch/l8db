import { useSortable } from "@dnd-kit/react/sortable";
import {
  ArchiveIcon,
  BracesIcon,
  EyeIcon,
  LoaderCircleIcon,
  PackageIcon,
  PanelRightIcon,
  SquareArrowOutUpRightIcon,
  SquareTerminalIcon,
  TableIcon,
  UsersIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { motion, useIsPresent, useReducedMotion } from "motion/react";
import { memo, type Ref, type RefObject, useCallback } from "react";
import { toast } from "sonner";
import { CopyAsMenu } from "@/components/copy-as-menu";
import { HotkeyMenuShortcut } from "@/components/hotkey-menu-shortcut";
import { NewBadge } from "@/components/new-badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { AiFlash } from "@/features/automation/ai-flash";
import { TabRuntime } from "@/features/shell/table-tabs/tab-runtime";
import { TabStatusMarkers } from "@/features/shell/table-tabs/tab-status-markers";
import type { ConnectionEnvironment } from "@/lib/connections";
import { EASE_OUT, SPRING_PRESS, SPRING_TAB } from "@/lib/ease";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { focusNeighborTab } from "@/lib/keyboard-nav";
import { onPress } from "@/lib/press";
import { useSettingsStore } from "@/lib/settings";
import type { SplitEdge } from "@/lib/split-layout";
import { isBoundToSplit, useSplitView } from "@/lib/split-view";
import { useStagedEdits } from "@/lib/staged-edits";
import { underPointer } from "@/lib/tab-drop";
import { tabLabel } from "@/lib/tab-navigation";
import { tabHasStagedChanges, tabHasTransaction } from "@/lib/tab-transactions";
import { canPopOut, popOutTab, returnTab, useTabPoppedOut } from "@/lib/tab-windows";
import { isQueryTabDirty, type Tab, tabKey } from "@/lib/table-tabs";
import { TOOL_TABS } from "@/lib/tool-tabs";
import { useTransactionStore } from "@/lib/transactions";
import { claimContentFocus } from "@/lib/use-tab-content-focus";
import { cn } from "@/lib/utils";

export interface TableTabActions {
  preload: (tab: Tab) => void;
  navigate: (tab: Tab) => void;
  close: (tab: Tab) => void;
  closeOthers: (tab: Tab) => void;
  closeToRight: (tab: Tab) => void;
  closeAll: () => void;
  split: (tab: Tab, edge: SplitEdge) => void;
  moveTo?: (tab: Tab, pane: number) => void;
  shift?: (tab: Tab, delta: -1 | 1) => void;
  detach?: (tab: Tab) => void;
}

export interface TableTabsSortableTabProps {
  tab: Tab;
  index: number;
  isActive: boolean;
  isPending?: boolean;
  dimmed?: boolean;
  group?: string;
  pane?: number | null;
  paneCount?: number;
  color?: string | null;
  connectionId?: string | null;
  environment?: ConnectionEnvironment | null;
  canSplit?: boolean;
  hasTabsToRight: boolean;
  tabsCount: number;
  actions: RefObject<TableTabActions>;
  ref?: Ref<HTMLDivElement>;
}

export function tabVisual(tab: Tab) {
  switch (tab.kind) {
    case "query":
      return { Icon: SquareTerminalIcon, iconColor: "text-sky-500" };
    case "function":
      return { Icon: BracesIcon, iconColor: "text-violet-500" };
    case "procedure":
      return { Icon: BracesIcon, iconColor: "text-fuchsia-500" };
    case "extension":
      return { Icon: PackageIcon, iconColor: "text-amber-500" };
    case "extension-panel":
      return { Icon: PanelRightIcon, iconColor: "text-teal-500" };
    case "package":
      return { Icon: PackageIcon, iconColor: "text-violet-500" };
    case "role":
      return { Icon: UsersIcon, iconColor: "text-rose-500" };
    case "trigger":
      return { Icon: ZapIcon, iconColor: "text-orange-500" };
    case "view-editor":
      return { Icon: EyeIcon, iconColor: "text-cyan-500" };
    case "alter-table":
      return { Icon: WrenchIcon, iconColor: "text-orange-500" };
    case "bucket":
      return { Icon: ArchiveIcon, iconColor: "text-orange-500" };
    case "tool": {
      const { Icon, iconColor } = TOOL_TABS[tab.tool];
      return { Icon, iconColor };
    }
    default:
      return (tab.entityType ?? "table") === "view"
        ? { Icon: EyeIcon, iconColor: "text-cyan-500" }
        : { Icon: TableIcon, iconColor: "text-emerald-500" };
  }
}

export const TableTabsSortableTab = memo(function TableTabsSortableTab({
  tab,
  index,
  isActive,
  isPending = false,
  dimmed = false,
  group = "main",
  pane = null,
  paneCount = 0,
  color = null,
  connectionId = null,
  environment = null,
  canSplit = true,
  hasTabsToRight,
  tabsCount,
  actions,
  ref: presenceRef,
}: TableTabsSortableTabProps) {
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const easyMode = useSettingsStore((state) => state.easyMode);
  const detachable = useSplitView((state) => pane !== null && !isBoundToSplit(state, tabKey(tab)));
  const {
    ref: sortableRef,
    handleRef,
    isDragging,
  } = useSortable({
    id: `${group}:${tabKey(tab)}`,
    index,
    group,
    type: "tab",
    accept: (source) =>
      source.type === "tab" && (source.data as { group?: string } | undefined)?.group === group,
    collisionDetector: underPointer,
    data: { key: tabKey(tab), group, pane },
  });

  const transaction = useTransactionStore((state) =>
    tabHasTransaction(tab, connectionId, state.transactions),
  );
  const staged = useStagedEdits((state) => tabHasStagedChanges(tab, connectionId, state.tables));
  const { Icon, iconColor } = tabVisual(tab);
  const poppedOut = useTabPoppedOut(tabKey(tab));
  const popoutFeature = useNewFeatureVisibility<HTMLDivElement>("workspace.tab-popout");
  const windowFailed = (error: unknown) => toast.error(`Fenster: ${String(error)}`);

  const label = tabLabel(tab);
  const defaultContent = (
    <>
      <span
        className={cn(
          "relative grid size-5 shrink-0 place-items-center rounded-full before:absolute before:inset-0 before:rounded-full before:bg-current before:opacity-10",
          iconColor,
        )}
      >
        {isPending ? (
          <LoaderCircleIcon className="relative size-3 motion-safe:animate-spin" />
        ) : (
          <Icon className="relative size-3" />
        )}
      </span>
      <span className="truncate font-medium">{label}</span>
      {tab.kind === "query" && <TabRuntime tabId={tab.id} />}
      {poppedOut && (
        <SquareArrowOutUpRightIcon
          aria-label="In eigenem Fenster"
          className="size-3 shrink-0 text-muted-foreground"
        />
      )}
      <TabStatusMarkers
        environment={environment}
        transaction={transaction}
        staged={staged}
        isActive={isActive}
      />
      {color && (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
      )}
    </>
  );
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      sortableRef(element);
      if (typeof presenceRef === "function") presenceRef(element);
      else if (presenceRef) presenceRef.current = element;
    },
    [sortableRef, presenceRef],
  );
  const onPreload = () => actions.current.preload(tab);
  const onClose = () => actions.current.close(tab);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <motion.div
          ref={ref}
          data-tab-key={tabKey(tab)}
          layout={!isDragging && !reduceMotion ? "position" : false}
          layoutDependency={index}
          initial={reduceMotion ? false : { opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={
            reduceMotion
              ? { opacity: 0, transition: { duration: 0 } }
              : {
                  opacity: 0,
                  width: 0,
                  paddingLeft: 0,
                  paddingRight: 0,
                  marginRight: pane === null ? -4 : -2,
                  transition: { duration: 0.22, ease: EASE_OUT, opacity: { duration: 0.12 } },
                }
          }
          transition={{ layout: SPRING_TAB, default: SPRING_TAB }}
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }}
          onMouseDown={(event) => {
            if (event.button === 1) event.preventDefault();
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className={cn(
            "group relative isolate flex h-7 shrink-0 cursor-grab items-center rounded-full pl-1 pr-0.5 text-xs transition-[background-color,box-shadow,color] duration-200 active:cursor-grabbing",
            isActive
              ? "text-foreground"
              : "text-muted-foreground hover:bg-card/70 hover:text-foreground",
            isDragging && "z-10 cursor-grabbing opacity-90 shadow-md ring-1 ring-ring/40",
            !isPresent && "pointer-events-none overflow-hidden [&>*]:shrink-0",
          )}
        >
          <AiFlash id={`tab:${tabKey(tab)}`} neon />
          {isActive && (
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-0 -z-10 rounded-full bg-card",
                dimmed
                  ? "ring-1 ring-inset ring-border/80"
                  : "shadow-[0_1px_3px_color-mix(in_oklab,var(--primary)_14%,transparent)] ring-1 ring-inset ring-primary/10",
              )}
            />
          )}
          <motion.button
            type="button"
            ref={handleRef}
            whileTap={reduceMotion || isDragging ? undefined : { scale: 0.96 }}
            transition={SPRING_PRESS}
            onPointerEnter={onPreload}
            onFocus={onPreload}
            {...onPress<HTMLButtonElement>((event) => {
              actions.current.navigate(tab);
              if (isActive && event.detail > 0) claimContentFocus();
            })}
            onKeyDown={(event) => {
              if (event.key !== "Delete" || event.altKey || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              focusNeighborTab(event.currentTarget);
              onClose();
            }}
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            aria-busy={isPending || undefined}
            title={label}
            aria-current={isActive ? (dimmed ? "true" : "page") : undefined}
            className="flex h-full min-w-0 max-w-44 items-center gap-1.5 rounded-full pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {defaultContent}
            {tab.kind === "query" && tab.externalChange && (
              <span className="shrink-0 text-amber-500" title="Datei extern geändert">
                !
              </span>
            )}
            {tab.kind === "query" && isQueryTabDirty(tab) && (
              <span className="shrink-0 text-amber-500" title="Ungespeicherte Änderungen">
                ●
              </span>
            )}
          </motion.button>
          <button
            type="button"
            onClick={onClose}
            tabIndex={-1}
            aria-label={`${label} schließen`}
            data-hotkey={isActive ? "tab.close" : undefined}
            className={cn(
              "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-[background-color,color,opacity,transform] duration-200 hover:bg-foreground/10 hover:text-foreground motion-safe:active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
            )}
          >
            <XIcon className="size-3" />
          </button>
        </motion.div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onClose}>
          Schließen
          <HotkeyMenuShortcut command="tab.close" />
        </ContextMenuItem>
        <ContextMenuItem
          disabled={tabsCount <= 1}
          onSelect={() => actions.current.closeOthers(tab)}
        >
          Andere schließen
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!hasTabsToRight}
          onSelect={() => actions.current.closeToRight(tab)}
        >
          Tabs rechts schließen
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.current.closeAll()}>
          Alle schließen
        </ContextMenuItem>
        {actions.current.shift && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={index === 0}
              onSelect={() => actions.current.shift?.(tab, -1)}
            >
              Nach links verschieben
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!hasTabsToRight}
              onSelect={() => actions.current.shift?.(tab, 1)}
            >
              Nach rechts verschieben
            </ContextMenuItem>
          </>
        )}
        {!easyMode && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!canSplit}
              onSelect={() => actions.current.split(tab, "right")}
            >
              Rechts teilen
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!canSplit}
              onSelect={() => actions.current.split(tab, "bottom")}
            >
              Unten teilen
            </ContextMenuItem>
            {paneCount > 1 &&
              Array.from({ length: paneCount }, (_, target) => target)
                .filter((target) => target !== pane)
                .map((target) => (
                  <ContextMenuItem
                    key={target}
                    onSelect={() => actions.current.moveTo?.(tab, target)}
                  >
                    In Bereich {target + 1} verschieben
                  </ContextMenuItem>
                ))}
            {detachable && (
              <ContextMenuItem onSelect={() => actions.current.detach?.(tab)}>
                Aus geteilter Ansicht lösen
              </ContextMenuItem>
            )}
          </>
        )}
        {pane === null && canPopOut(tab) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              ref={popoutFeature.ref}
              disabled={!poppedOut && (transaction || staged)}
              onSelect={() =>
                void (poppedOut ? returnTab(tabKey(tab)) : popOutTab(tab)).catch(windowFailed)
              }
            >
              <span className="flex-1">
                {poppedOut ? "Zurück ins Hauptfenster" : "In eigenem Fenster öffnen"}
              </span>
              {popoutFeature.isNew && <NewBadge />}
            </ContextMenuItem>
          </>
        )}
        {(tab.kind === "table" || tab.kind === "query") && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => {
                void import("@/lib/shared-tab-open").then(
                  ({ captureSharedTab, copySharedTabLink }) => {
                    const shared = captureSharedTab(tab);
                    if (shared) void copySharedTabLink(shared);
                  },
                );
              }}
            >
              Link kopieren
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => {
                void Promise.all([
                  import("@/lib/shared-tab-open"),
                  import("@/lib/saved-tabs"),
                ]).then(([{ captureSharedTab }, { useSavedTabsStore }]) => {
                  const shared = captureSharedTab(tab);
                  if (!shared) return;
                  if (useSavedTabsStore.getState().saveTab(shared, label))
                    toast.success(`${label} global gespeichert`);
                  else toast.error(`${label} konnte nicht gespeichert werden`);
                });
              }}
            >
              Global speichern
            </ContextMenuItem>
          </>
        )}
        {tab.kind === "table" && (
          <>
            <ContextMenuSeparator />
            <CopyAsMenu name={tab.table} qualifiedName={`${tab.schema}.${tab.table}`} />
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
});
