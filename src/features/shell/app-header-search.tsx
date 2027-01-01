import { useHotkey, useHotkeys } from "@tanstack/react-hotkeys";
import { Search } from "lucide-react";
import {
  type CSSProperties,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { NewBadge } from "@/components/new-badge";
import { DynamicIsland } from "@/features/shell/dynamic-island";
import { commandById, formatHotkeyDisplay, onHotkeyAction, useResolvedHotkey } from "@/lib/hotkeys";
import { lazy } from "@/lib/lazy";
import { useHasNewFeatures } from "@/lib/new-features";
import { inFront } from "@/lib/open-layers";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";

const SearchPalette = lazy(() =>
  import("@/features/shell/app-header-search/search-palette").then(({ SearchPalette }) => ({
    default: SearchPalette,
  })),
);
const ObjectSearchDialog = lazy(() =>
  import("@/features/objects/object-search-dialog").then(({ ObjectSearchDialog }) => ({
    default: ObjectSearchDialog,
  })),
);
const ReportIssueDialog = lazy(() =>
  import("@/features/settings/report-issue-dialog").then(({ ReportIssueDialog }) => ({
    default: ReportIssueDialog,
  })),
);
const ShortcutsDialog = lazy(() =>
  import("@/features/shell/shortcuts-dialog").then(({ ShortcutsDialog }) => ({
    default: ShortcutsDialog,
  })),
);

export function AppHeaderSearch() {
  const dynamicIsland = useSettingsStore((state) => state.dynamicIsland);
  const [open, setOpen] = useState(false);
  const paletteMounted = useRef(false);
  if (open) paletteMounted.current = true;
  const [initialQuery, setInitialQuery] = useState("");
  const openSearch = useCallback((prefix = "") => {
    setInitialQuery(prefix);
    setOpen(true);
  }, []);
  const [objectSearchOpen, setObjectSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const objectSearchMounted = useRef(false);
  const shortcutsMounted = useRef(false);
  const [reportOpen, setReportOpen] = useState(false);
  const reportMounted = useRef(false);
  if (reportOpen) reportMounted.current = true;
  if (objectSearchOpen) objectSearchMounted.current = true;
  if (shortcutsOpen) shortcutsMounted.current = true;
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const paletteHotkey = useResolvedHotkey("palette.open");
  const quickOpenHotkey = useResolvedHotkey("palette.quickOpen");
  const shortcutsHotkey = useResolvedHotkey("shortcuts.open");
  const focusSearchHotkey = useResolvedHotkey("app.focusSearch");
  const reportHotkey = useResolvedHotkey("issue.report");
  const searchNew = useHasNewFeatures("search");
  const searchLive = () => open || inFront();

  useHotkeys(
    [
      {
        hotkey: paletteHotkey,
        callback: () => {
          if (open) setOpen(false);
          else openSearch();
        },
        options: { enabled: searchLive, ignoreInputs: false },
      },
      {
        hotkey: quickOpenHotkey,
        callback: () => openSearch(),
        options: { enabled: searchLive, ignoreInputs: false },
      },
      {
        hotkey: shortcutsHotkey,
        callback: () => setShortcutsOpen((previous) => !previous),
        options: { enabled: () => shortcutsOpen || inFront(), ignoreInputs: false },
      },
      {
        hotkey: reportHotkey,
        callback: () => setReportOpen(true),
        options: { enabled: inFront, ignoreInputs: false },
      },
      {
        hotkey: focusSearchHotkey,
        callback: () => searchButtonRef.current?.focus(),
        options: { enabled: inFront, ignoreInputs: false },
      },
    ],
    { preventDefault: true, stopPropagation: true },
  );

  useHotkey(
    (commandById("palette.open")?.aliases?.[0] ?? "Mod+Shift+P") as never,
    () => openSearch("> "),
    { enabled: searchLive, ignoreInputs: false, preventDefault: true, stopPropagation: true },
  );

  useEffect(() => onHotkeyAction("objects.search", () => setObjectSearchOpen(true)), []);
  useEffect(() => onHotkeyAction("app.focusSearch", () => openSearch()), [openSearch]);
  useEffect(() => onHotkeyAction("shortcuts.open", () => setShortcutsOpen(true)), []);
  useEffect(() => onHotkeyAction("issue.report", () => setReportOpen(true)), []);

  const handleOpenObjectSearch = useCallback(() => setObjectSearchOpen(true), []);
  const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);

  const searchButton = useMemo(
    () =>
      dynamicIsland ? (
        <DynamicIsland
          buttonRef={searchButtonRef}
          shortcut={formatHotkeyDisplay(paletteHotkey)}
          badge={searchNew ? <NewBadge /> : undefined}
          onOpen={() => openSearch()}
        />
      ) : (
        <button
          data-feature="search.commands"
          type="button"
          ref={searchButtonRef}
          data-tour="header-search"
          data-toast-origin
          aria-label="Suchen"
          onClick={() => openSearch()}
          style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
          className={cn(
            "inline-flex h-7 w-full max-w-[460px] items-center gap-2 rounded-full",
            "border border-border/70 bg-muted/40 px-3 @max-[8rem]/header-search:gap-0 @max-[8rem]/header-search:px-1.5",
            "text-xs text-muted-foreground transition-colors",
            "cursor-pointer select-none",
            "hover:border-primary/35 hover:bg-card",
          )}
        >
          <Search className="size-3.5 shrink-0 opacity-60" strokeWidth={2} />
          <span className="min-w-0 flex-1 truncate text-left @max-[8rem]/header-search:hidden">
            Suchen
          </span>
          {searchNew ? <NewBadge /> : null}
          <kbd className="inline-flex shrink-0 items-center rounded-full border border-border/60 @max-[8rem]/header-search:hidden bg-background/70 px-1.5 py-px font-sans text-[10px]">
            {formatHotkeyDisplay(paletteHotkey)}
          </kbd>
        </button>
      ),
    [dynamicIsland, openSearch, paletteHotkey, searchNew],
  );

  return (
    <>
      {searchButton}
      {paletteMounted.current && (
        <Suspense fallback={null}>
          <SearchPalette
            open={open}
            onOpenChange={setOpen}
            initialQuery={initialQuery}
            shortcutsHotkey={shortcutsHotkey}
            onOpenObjectSearch={handleOpenObjectSearch}
            onOpenShortcuts={handleOpenShortcuts}
          />
        </Suspense>
      )}
      {objectSearchMounted.current && (
        <Suspense fallback={null}>
          <ObjectSearchDialog open={objectSearchOpen} onOpenChange={setObjectSearchOpen} />
        </Suspense>
      )}
      {reportMounted.current && (
        <Suspense fallback={null}>
          <ReportIssueDialog open={reportOpen} onOpenChange={setReportOpen} />
        </Suspense>
      )}
      {shortcutsMounted.current && (
        <Suspense fallback={null}>
          <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        </Suspense>
      )}
    </>
  );
}
