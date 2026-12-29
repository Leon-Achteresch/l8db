import { Play, SearchIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { HotkeyKbd } from "@/components/hotkey-kbd";
import { TableStylePreview } from "@/features/settings/table-style-preview";
import { appSidebarData } from "@/features/sidebar/app-sidebar-data";
import { isEasyModeRouteVisible } from "@/lib/easy-mode";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { OnboardingPreviewChat } from "./onboarding-preview-chat";
import { OnboardingPreviewSidebar } from "./onboarding-preview-sidebar";

const RAIL = appSidebarData.navMain.slice(0, 11);
const SQL = [
  ["SELECT", " *"],
  ["FROM", " orders"],
  ["ORDER BY", " id;"],
];

export function OnboardingPreview({ chat }: { chat: boolean }) {
  const tableStyle = useSettingsStore((state) => state.tableStyle);
  const easyMode = useSettingsStore((state) => state.easyMode);
  return (
    <div
      aria-hidden
      data-onboarding-preview
      data-intro="preview"
      className="pointer-events-none flex w-full max-w-[56rem] flex-col overflow-hidden rounded-2xl bg-sidebar text-foreground shadow-2xl ring-1 shadow-black/15 ring-border/70 select-none"
    >
      <div className="relative flex h-9 shrink-0 items-center justify-center">
        <span className="absolute left-3 flex gap-1.5">
          <span className="size-2.5 rounded-full bg-foreground/15" />
          <span className="size-2.5 rounded-full bg-foreground/15" />
          <span className="size-2.5 rounded-full bg-foreground/15" />
        </span>
        <span className="flex h-6 w-56 items-center gap-1.5 rounded-full bg-muted px-2.5 text-[11px] text-muted-foreground">
          <SearchIcon className="size-3" />
          Shop
        </span>
      </div>
      <div className="flex min-h-0">
        <div className="flex w-10 shrink-0 flex-col items-center gap-1 pb-2">
          {RAIL.filter((item) => isEasyModeRouteVisible(item.url, easyMode)).map((item) => (
            <span
              key={item.url}
              data-intro="rail"
              className={cn(
                "flex size-7 items-center justify-center rounded-lg text-muted-foreground",
                item.url === "/query" && "bg-sidebar-accent text-foreground",
              )}
            >
              <MorphIcon icon={item.icon} className="size-3.5" strokeWidth={2} />
            </span>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 overflow-hidden rounded-tl-xl bg-background">
          {!chat && <OnboardingPreviewSidebar />}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-start gap-3 px-4 py-3">
              <pre className="min-w-0 flex-1 overflow-hidden font-mono text-xs leading-5">
                {SQL.map(([keyword, rest]) => (
                  <span key={keyword} data-intro="sql" className="block w-fit overflow-hidden">
                    <span data-intro="sql-text" className="block">
                      <span className="text-primary">{keyword}</span>
                      {rest}
                    </span>
                  </span>
                ))}
              </pre>
              <span
                data-intro="run"
                className="flex shrink-0 items-center gap-2 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-medium text-primary-foreground"
              >
                <Play className="size-3 fill-current" />
                Ausführen
              </span>
            </div>
            <div className="flex items-center gap-4 px-4 pb-2 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                Anweisung <HotkeyKbd command="query.runStatement" />
              </span>
              <span className="flex items-center gap-1.5">
                Skript <HotkeyKbd command="query.runScript" />
              </span>
            </div>
            <div data-intro="rows" className="overflow-hidden">
              <div data-intro="table">
                <TableStylePreview style={tableStyle} bare />
                <div className="px-4 py-2 text-[11px] text-muted-foreground tabular-nums">
                  13 Zeilen · 12 ms
                </div>
              </div>
            </div>
          </div>
          {chat && <OnboardingPreviewChat />}
        </div>
      </div>
    </div>
  );
}
