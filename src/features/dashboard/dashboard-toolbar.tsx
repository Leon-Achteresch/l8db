import {
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FolderOpenIcon,
  LayoutDashboardIcon,
  LibraryIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  PresentationIcon,
  RainbowIcon,
  RefreshCwIcon,
  ShapesIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { IconButton } from "@/components/icon-button";
import {
  IconMenu,
  IconMenuContent,
  IconMenuItem,
  IconMenuRadioItem,
  IconMenuSeparator,
} from "@/components/icon-menu";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { UndoRedoControls } from "@/components/undo-redo-controls";
import { fileLabel } from "@/lib/dashboard-file";
import {
  BLOCK_HINT,
  BLOCK_LABEL,
  type BlockKind,
  type Dashboard,
  type DashboardPaletteMode,
  type Period,
  redoDashboards,
  undoDashboards,
  useDashboardPalette,
} from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";
import { cn } from "@/lib/utils";
import { DashboardRefreshSelect } from "./dashboard-refresh-select";
import { PeriodPicker } from "./period-picker";
import { useUpdatedAt } from "./use-updated-at";

export function DashboardToolbar({
  dashboard,
  siblings,
  database,
  editing,
  compact,
  outline = false,
  canUndo,
  canRedo,
  hasNew,
  period,
  onPeriod,
  onSelect,
  onCreate,
  onUpdate,
  onNewChart,
  onAddBlock,
  onPresent,
  onReload,
  onDrawer,
  onDesign,
}: {
  dashboard: Dashboard;
  siblings: Dashboard[];
  database: string | null;
  editing: boolean;
  compact: boolean;
  outline?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasNew: boolean;
  period: Period | null;
  onPeriod: (period: Period | null) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onUpdate: (patch: Partial<Dashboard>) => void;
  onNewChart: () => void;
  onAddBlock: (type: BlockKind) => void;
  onPresent: () => void;
  onReload: () => void;
  onDesign: () => void;
  onDrawer: (drawer: "dashboards" | "charts") => void;
}) {
  const hasNewDesign = useHasNewFeatures("dashboard.design");
  const blocksFeature = useNewFeatureVisibility<HTMLButtonElement>("dashboard.blocks");
  const appFeature = useNewFeatureVisibility<HTMLDivElement>("dashboard.blocks.app");
  const presentFeature = useNewFeatureVisibility<HTMLButtonElement>("dashboard.present");
  const paletteMode = useDashboardPalette((s) => s.mode);
  const setPaletteMode = useDashboardPalette((s) => s.setMode);
  const { fetching, updatedAt } = useUpdatedAt();
  const inOutline = outline && "@[960px]/dashboard:hidden!";
  const inMenu = editing ? "@max-5xl/toolbar:hidden" : "@max-2xl/toolbar:hidden";

  return (
    <div className="dashboard-toolbar @container/toolbar flex h-11 min-w-0 shrink-0 items-center gap-2 overflow-hidden px-3">
      <div
        className={cn(
          "flex min-w-36 items-center gap-0.5",
          !(editing && !compact) && "max-w-[35%] shrink-0",
        )}
      >
        <AnimatePresence initial={false}>
          {database && !compact && (
            <motion.span
              key="presence"
              {...appear("rise")}
              className={cn(
                "mr-1 hidden max-w-40 shrink-0 items-center gap-2 truncate text-sm text-muted-foreground",
                editing ? "@7xl/toolbar:flex" : "@4xl/toolbar:flex",
              )}
            >
              <span className="truncate">{database}</span>
              <span className="text-muted-foreground/50">/</span>
            </motion.span>
          )}
        </AnimatePresence>
        <span className="mr-1 grid size-6 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <LayoutDashboardIcon className="size-3.5" />
        </span>
        {editing && !compact && (
          <Input
            className="h-7 w-48 border-transparent bg-transparent px-1.5 text-sm font-semibold shadow-none hover:border-border dark:bg-transparent"
            aria-label="Dashboard-Name"
            value={dashboard.name}
            onChange={(event) => onUpdate({ name: event.target.value })}
          />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Dashboard auswählen"
              className={cn(
                "h-7 min-w-0 shrink gap-1 px-1.5 text-sm font-semibold",
                editing && !compact && "w-7 shrink-0 px-0",
              )}
            >
              <AnimatePresence initial={false}>
                {!(editing && !compact) && (
                  <motion.span key="presence" {...appear("fade")} className="truncate">
                    {dashboard.name}
                  </motion.span>
                )}
              </AnimatePresence>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel className="truncate text-[11px] font-normal text-muted-foreground">
              Dashboards · {database || "Aktive Datenbank"}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup value={dashboard.id} onValueChange={onSelect}>
              {siblings.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id}>
                  <span className="truncate">{item.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onCreate}>
              <span className="grid size-5 place-items-center rounded-md bg-primary/10 text-primary">
                <PlusIcon className="size-3" />
              </span>
              Neues Dashboard
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onDrawer("dashboards")}>
              <span className="grid size-5 place-items-center rounded-md bg-muted text-muted-foreground">
                <FolderOpenIcon className="size-3" />
              </span>
              Dashboards verwalten…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AnimatePresence initial={false}>
          {dashboard.filePath && (
            <motion.span
              key="presence"
              {...appear("fade")}
              title={dashboard.filePath}
              className="ml-1 max-w-48 truncate rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {fileLabel(dashboard.filePath)}
            </motion.span>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {dashboard.mcpId && dashboard.mcpId !== dashboard.id && (
            <motion.span
              key="presence"
              {...appear("fade")}
              title="Über den l8db-MCP von einem KI-Assistenten angelegt. Änderungen werden in beide Richtungen synchronisiert."
              className="ml-1 shrink-0 rounded border border-primary/40 px-1.5 py-0.5 text-[10px] font-medium text-primary"
            >
              MCP
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      {!compact && (
        <>
          <span className="mx-1 h-5 w-px shrink-0 bg-border" />
          <PeriodPicker
            value={period}
            onChange={onPeriod}
            perWidget
            className="min-w-14 overflow-hidden"
          />
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {editing && (
              <UndoRedoControls
                canUndo={canUndo}
                canRedo={canRedo}
                onUndo={undoDashboards}
                onRedo={redoDashboards}
              />
            )}
            <div className="flex items-center">
              <IconButton
                variant="ghost"
                size="icon-sm"
                aria-label="Jetzt neu laden"
                disabled={fetching}
                onClick={onReload}
              >
                <RefreshCwIcon className={cn(fetching && "animate-spin")} />
              </IconButton>
              <DashboardRefreshSelect
                value={dashboard.refreshSec}
                onChange={(refreshSec) => onUpdate({ refreshSec })}
                className={cn(
                  "gap-1 border-transparent bg-transparent px-1.5 shadow-none hover:bg-muted dark:bg-transparent",
                  inMenu,
                  inOutline,
                )}
              />
            </div>
            <AnimatePresence initial={false}>
              {updatedAt && (
                <motion.span
                  key="presence"
                  {...presence("fade")}
                  className={cn(
                    "hidden text-xs tabular-nums text-muted-foreground @[1180px]/toolbar:inline",
                    inOutline,
                  )}
                >
                  Aktualisiert {updatedAt}
                </motion.span>
              )}
            </AnimatePresence>
            <IconButton
              variant="ghost"
              size="icon-sm"
              className={inMenu}
              aria-label="Gespeicherte Charts"
              onClick={() => onDrawer("charts")}
            >
              <LibraryIcon />
            </IconButton>
            <Button
              data-feature="dashboard.present"
              ref={presentFeature.ref}
              variant="ghost"
              size="sm"
              className={cn("h-7", inMenu, inOutline)}
              aria-label="Präsentieren"
              onClick={onPresent}
            >
              <PresentationIcon />
              <span
                className={cn(
                  "hidden",
                  editing ? "@7xl/toolbar:inline" : "@[1000px]/toolbar:inline",
                )}
              >
                Präsentieren
              </span>
              {presentFeature.isNew && <NewBadge />}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={cn("h-7", inOutline)}
              aria-label="Design"
              onClick={onDesign}
            >
              <PaletteIcon />
              <span className="hidden @[760px]/toolbar:inline">Design</span>
              {hasNewDesign && <NewBadge />}
            </Button>
            {editing ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7"
                  aria-label="Fertig"
                  onClick={() => onUpdate({ locked: true })}
                >
                  <CheckIcon />
                  <span className="hidden @[860px]/toolbar:inline">Fertig</span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      ref={blocksFeature.ref}
                      variant="outline"
                      size="sm"
                      className="h-7"
                      aria-label="Element hinzufügen"
                    >
                      <ShapesIcon />
                      <span className="hidden @[860px]/toolbar:inline">Element</span>
                      {blocksFeature.isNew && <NewBadge />}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                      Inhalte für diese Seite
                    </DropdownMenuLabel>
                    {(Object.keys(BLOCK_LABEL) as BlockKind[]).map((type) => (
                      <DropdownMenuItem
                        key={type}
                        ref={type === "app" ? appFeature.ref : undefined}
                        onSelect={() => onAddBlock(type)}
                      >
                        <div className="grid">
                          <span className="flex items-center gap-2">
                            {BLOCK_LABEL[type]}
                            {type === "app" && appFeature.isNew && <NewBadge />}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {BLOCK_HINT[type]}
                          </span>
                        </div>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  size="sm"
                  className="h-7"
                  aria-label="Chart erstellen"
                  onClick={onNewChart}
                  data-feature="dashboard.new-chart"
                >
                  <PlusIcon /> Chart
                  <span className="hidden @[860px]/toolbar:inline">erstellen</span>
                  {hasNew && <NewBadge />}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                className="h-7"
                aria-label="Dashboard bearbeiten"
                onClick={() => onUpdate({ locked: false })}
              >
                <PencilIcon /> Bearbeiten
                {hasNew && <NewBadge />}
              </Button>
            )}
            <IconMenu>
              <DropdownMenuTrigger asChild>
                <IconButton variant="ghost" size="icon-sm" aria-label="Weitere Dashboard-Aktionen">
                  <EllipsisIcon />
                </IconButton>
              </DropdownMenuTrigger>
              <IconMenuContent>
                <IconMenuItem
                  icon={<RefreshCwIcon />}
                  label="Jetzt neu laden"
                  onSelect={onReload}
                />
                <IconMenuSeparator />
                <DropdownMenuRadioGroup
                  value={paletteMode}
                  onValueChange={(mode) => setPaletteMode(mode as DashboardPaletteMode)}
                >
                  <IconMenuRadioItem
                    icon={<PaletteIcon />}
                    label="Farben: Verbindungsfarbe"
                    value="connection"
                  />
                  <IconMenuRadioItem icon={<RainbowIcon />} label="Farben: Bunt" value="vivid" />
                </DropdownMenuRadioGroup>
                <IconMenuSeparator />
                <IconMenuItem
                  icon={<PresentationIcon />}
                  label="Präsentieren"
                  onSelect={onPresent}
                />
                <IconMenuItem
                  icon={<FolderOpenIcon />}
                  label="Dashboards verwalten"
                  onSelect={() => onDrawer("dashboards")}
                />
                <IconMenuItem
                  icon={<LibraryIcon />}
                  label="Gespeicherte Charts"
                  onSelect={() => onDrawer("charts")}
                />
              </IconMenuContent>
            </IconMenu>
          </div>
        </>
      )}
    </div>
  );
}
