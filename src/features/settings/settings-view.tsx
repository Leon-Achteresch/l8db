import { useHotkey } from "@tanstack/react-hotkeys";
import { useNavigate } from "@tanstack/react-router";
import { ListFilter } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef } from "react";
import { ChangeSurface } from "@/components/motion/change-surface";
import { SettingsAboutTab } from "@/features/settings/settings-about-tab";
import { SettingsAppearanceTab } from "@/features/settings/settings-appearance-tab";
import { SettingsCliTab } from "@/features/settings/settings-cli-tab";
import { SettingsCloudTab } from "@/features/settings/settings-cloud-tab";
import { SettingsDataTab } from "@/features/settings/settings-data-tab";
import { SettingsEditorTab } from "@/features/settings/settings-editor-tab";
import { SettingsExtensionsTab } from "@/features/settings/settings-extensions-tab";
import { SettingsGeneralTab } from "@/features/settings/settings-general-tab";
import { SettingsHotkeysTab } from "@/features/settings/settings-hotkeys-tab";
import { SettingsPrivacyTab } from "@/features/settings/settings-privacy-tab";
import { SettingsSearch } from "@/features/settings/settings-search";
import { SettingsSearchResults } from "@/features/settings/settings-search-results";
import {
  groupSettingHits,
  SETTING_HITS,
  searchSettings,
} from "@/features/settings/settings-search-results/search-settings";
import { SettingsSecurityTab } from "@/features/settings/settings-security-tab";
import { SETTINGS_TABS, SettingsSidebar } from "@/features/settings/settings-sidebar";
import { SettingsStorageTab } from "@/features/settings/settings-storage-tab";
import { useDebounced } from "@/lib/hooks/use-debounced";
import { useModifiedSettings } from "@/lib/hooks/use-modified-settings";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { useSearchOutcome } from "@/lib/hooks/use-search-outcome";
import { useResolvedHotkey } from "@/lib/hotkeys";
import { inFront } from "@/lib/open-layers";
import { resolveSettingsTab, useSettingsViewState } from "@/lib/settings-view-state";
import { cn } from "@/lib/utils";

const PREVIEW_DELAY_MS = 120;
const SPOTLIGHT_MS = 2400;
const SETTLE_MS = 400;
const CONTROLS = "fieldset :is(input, button, select, textarea, a):not(:disabled)";

function findSettingRow(root: HTMLElement | null, id: string | undefined): HTMLElement | null {
  if (!root || !id) return null;
  return (
    root.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(id)}"]`) ??
    findSettingRow(root, SETTING_HITS.get(id)?.parentId)
  );
}

function focusSettingControl(row: HTMLElement | null) {
  const control =
    row?.querySelector<HTMLElement>("fieldset input:checked:not(:disabled)") ??
    row?.querySelector<HTMLElement>(CONTROLS) ??
    row;
  control?.focus({ preventScroll: true });
}

export function SettingsView() {
  const routeTab = useRouterSelect((state) =>
    state.location.pathname === "/settings"
      ? (state.location.search as { tab?: string }).tab
      : undefined,
  );
  const routeSetting = useRouterSelect((state) =>
    state.location.pathname === "/settings"
      ? (state.location.search as { setting?: string }).setting
      : undefined,
  );
  const routeCategory =
    (routeSetting && SETTING_HITS.get(routeSetting)?.tabId) ||
    (routeTab && resolveSettingsTab(routeTab));
  const navigate = useNavigate();
  const { category, query, modifiedOnly, hit, setCategory, setQuery, setModifiedOnly } =
    useSettingsViewState();
  const { modified } = useModifiedSettings();
  const { ref: featureRef } = useNewFeatureVisibility<HTMLDivElement>(
    "settings.general.workspace-tab",
  );
  const mainRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusControlNext = useRef(false);
  const listId = useId();
  const searchHotkey = useResolvedHotkey("settings.search");

  const searching = query.trim() !== "" || modifiedOnly;
  const groups = useMemo(
    () =>
      searching ? groupSettingHits(searchSettings(query, modifiedOnly ? modified : undefined)) : [],
    [searching, query, modifiedOnly, modified],
  );
  const hits = groups.flatMap((group) => group.hits);
  const activeId = searching ? (hit ?? hits[0]?.id) : undefined;
  const setOutcome = useSearchOutcome("settings", query, hits.length);
  const previewId = useDebounced(activeId, PREVIEW_DELAY_MS);
  const spotlightId = searching ? previewId : hit;

  useEffect(() => {
    const known = SETTINGS_TABS.some((tab) => tab.id === routeCategory);
    if (routeSetting || known)
      setCategory(
        known && routeCategory ? routeCategory : useSettingsViewState.getState().category,
        routeSetting,
      );
  }, [routeSetting, routeCategory, setCategory]);

  useEffect(() => {
    const tabId = searching && previewId ? SETTING_HITS.get(previewId)?.tabId : undefined;
    if (tabId) useSettingsViewState.setState({ category: tabId });
  }, [searching, previewId]);

  useEffect(() => {
    if (!spotlightId || (SETTING_HITS.get(spotlightId)?.tabId ?? category) !== category) return;
    let target: HTMLElement | null = null;
    const frame = requestAnimationFrame(() => {
      target = findSettingRow(contentRef.current, spotlightId);
      if (!target) {
        mainRef.current?.scrollTo({ top: 0 });
        return;
      }
      for (
        let details = target.closest("details");
        details;
        details = details.parentElement?.closest("details") ?? null
      )
        details.open = true;
      const page = target.querySelector("h2") !== null;
      const tall = target.offsetHeight > (mainRef.current?.clientHeight ?? 0) / 2;
      target.scrollIntoView({ block: page || tall ? "start" : "center" });
      target.toggleAttribute("data-spotlight", !page);
      if (!searching) target.focus({ preventScroll: true });
      else if (focusControlNext.current) focusSettingControl(target);
      focusControlNext.current = false;
    });
    const settle = setTimeout(() => target?.scrollIntoView({ block: "nearest" }), SETTLE_MS);
    const timer = searching
      ? undefined
      : setTimeout(() => useSettingsViewState.setState({ hit: null }), SPOTLIGHT_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      clearTimeout(timer);
      target?.removeAttribute("data-spotlight");
    };
  }, [spotlightId, category, searching]);

  useHotkey(
    searchHotkey,
    (event) => {
      event.preventDefault();
      const input = mainRef.current?.querySelector<HTMLInputElement>('input[type="search"]');
      input?.focus();
      input?.select();
    },
    { enabled: inFront, ignoreInputs: false },
  );

  const selectCategory = (tab: string) => {
    setCategory(tab);
    mainRef.current?.scrollTo({ top: 0 });
    void navigate({ to: "/settings", search: { tab }, replace: true });
  };

  const selectHit = (id: string) => useSettingsViewState.setState({ hit: id });

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!searching || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (query) setQuery("");
      else setModifiedOnly(false);
    } else if (event.key === "Enter" && activeId) {
      event.preventDefault();
      setOutcome("opened");
      if (activeId === previewId) focusSettingControl(findSettingRow(contentRef.current, activeId));
      else focusControlNext.current = true;
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && hits.length > 0) {
      event.preventDefault();
      const index = hits.findIndex((entry) => entry.id === activeId);
      const step = event.key === "ArrowDown" ? 1 : -1;
      selectHit(hits[(Math.max(index, step === 1 ? -1 : 0) + step + hits.length) % hits.length].id);
    }
  };

  return (
    <main
      ref={mainRef}
      className={cn(
        "workspace-canvas h-full w-full min-w-0 overflow-y-auto [container-type:size]",
        searching && "max-md:scroll-pt-52",
      )}
      data-tour="settings-page"
    >
      <div ref={featureRef} className="mx-auto w-full max-w-6xl px-6 py-8">
        <h1 className="mb-6 text-2xl font-bold tracking-tight text-foreground">Einstellungen</h1>
        <div className="grid grid-cols-1 gap-8 md:grid-cols-[240px_minmax(0,1fr)]">
          <aside
            className={cn(
              "shrink-0",
              searching &&
                "max-md:bg-background max-md:sticky max-md:top-0 max-md:z-10 max-md:-mx-6 max-md:px-6 max-md:py-3",
            )}
          >
            <div className="sticky top-8 flex max-h-[calc(100cqh-4rem)] flex-col gap-3">
              <SettingsSearch
                value={query}
                onChange={(next) => {
                  focusControlNext.current = false;
                  setQuery(next);
                }}
                onKeyDown={onSearchKeyDown}
                listId={listId}
                expanded={searching}
                activeOptionId={
                  hits.some((entry) => entry.id === activeId) ? `${listId}-${activeId}` : undefined
                }
              />
              {modified.size > 0 || modifiedOnly ? (
                <button
                  type="button"
                  aria-pressed={modifiedOnly}
                  onClick={() => setModifiedOnly(!modifiedOnly)}
                  className={cn(
                    "flex w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-[calc(0.375rem+var(--ui-density-step)/2)] text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    modifiedOnly
                      ? "bg-primary/10 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <ListFilter className="size-4" />
                  <span className="flex-1">Nur geänderte</span>
                  <span className="text-xs tabular-nums">{modified.size}</span>
                </button>
              ) : null}
              <div
                className={cn(
                  "-mx-1 min-h-0 overflow-y-auto px-1 pb-1",
                  searching && "max-md:h-32",
                )}
              >
                {searching ? (
                  <SettingsSearchResults
                    id={listId}
                    query={query}
                    groups={groups}
                    activeId={activeId}
                    onSelect={(id) => {
                      setOutcome("opened");
                      selectHit(id);
                    }}
                  />
                ) : (
                  <SettingsSidebar activeTab={category} onSelectTab={selectCategory} />
                )}
              </div>
            </div>
          </aside>
          <section
            ref={contentRef}
            className="@container -mx-1 min-w-0 flex-1 overflow-x-clip px-1"
            aria-label="Einstellungsoptionen"
            onClickCapture={() => {
              if (searching && previewId) setOutcome("opened");
              if (searching && previewId && hit !== previewId) selectHit(previewId);
            }}
          >
            <ChangeSurface
              changeKey={category}
              kind="section"
              order={SETTINGS_TABS.findIndex((tab) => tab.id === category)}
            >
              {category === "general" ? <SettingsGeneralTab /> : null}
              {category === "cloud" ? <SettingsCloudTab /> : null}
              {category === "appearance" ? <SettingsAppearanceTab /> : null}
              {category === "editor" ? <SettingsEditorTab /> : null}
              {category === "data" ? <SettingsDataTab /> : null}
              {category === "storage" ? <SettingsStorageTab /> : null}
              {category === "security" ? <SettingsSecurityTab /> : null}
              {category === "cli" ? <SettingsCliTab /> : null}
              {category === "extensions" ? <SettingsExtensionsTab /> : null}
              {category === "hotkeys" ? <SettingsHotkeysTab focusId={spotlightId} /> : null}
              {category === "privacy" ? <SettingsPrivacyTab /> : null}
              {category === "about" ? <SettingsAboutTab /> : null}
            </ChangeSurface>
          </section>
        </div>
      </div>
    </main>
  );
}
