import {
  Blocks,
  CodeXml,
  Database,
  HardDrive,
  Info,
  Keyboard,
  LockKeyhole,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Sliders,
  SquareTerminal,
} from "lucide-react";
import { motion } from "motion/react";
import { AttentionDot } from "@/components/attention-dot";
import { NewBadge } from "@/components/new-badge";
import { useCliNeedsAction } from "@/lib/cli-path";
import { SPRING_LAYOUT } from "@/lib/ease";
import { useVisibleUpdate } from "@/lib/hooks/use-visible-update";
import { hasNewFeatures, useSeenNewFeatures } from "@/lib/new-features";
import { cn } from "@/lib/utils";

export interface SettingsTabItem {
  id: string;
  label: string;
  icon: typeof Sliders;
}

export const SETTINGS_TAB_GROUPS: { label: string; tabs: SettingsTabItem[] }[] = [
  {
    label: "App",
    tabs: [
      { id: "general", label: "Allgemein", icon: Sliders },
      { id: "appearance", label: "Darstellung", icon: Monitor },
      { id: "hotkeys", label: "Tastenkürzel", icon: Keyboard },
    ],
  },
  {
    label: "Arbeiten",
    tabs: [
      { id: "data", label: "Tabellen & Abfragen", icon: Database },
      { id: "editor", label: "SQL-Editor", icon: CodeXml },
      { id: "security", label: "Sicherheit", icon: ShieldCheck },
    ],
  },
  {
    label: "Verbinden",
    tabs: [
      { id: "cloud", label: "Team & Sync", icon: RefreshCw },
      { id: "extensions", label: "Erweiterungen", icon: Blocks },
      { id: "cli", label: "Kommandozeile", icon: SquareTerminal },
    ],
  },
  {
    label: "System",
    tabs: [
      { id: "privacy", label: "Datenschutz", icon: LockKeyhole },
      { id: "storage", label: "Speicher", icon: HardDrive },
      { id: "about", label: "Über & Updates", icon: Info },
    ],
  },
];

export const SETTINGS_TABS = SETTINGS_TAB_GROUPS.flatMap((group) => group.tabs);

interface SettingsSidebarProps {
  activeTab: string;
  onSelectTab: (id: string) => void;
}

export function SettingsSidebar({ activeTab, onSelectTab }: SettingsSidebarProps) {
  const update = useVisibleUpdate();
  const seenFeatures = useSeenNewFeatures();
  const cliNeedsAction = useCliNeedsAction();

  return (
    <nav className="flex flex-col gap-4" aria-label="Einstellungskategorien">
      {SETTINGS_TAB_GROUPS.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          <p className="px-2.5 pb-1 text-xs text-muted-foreground/70">{group.label}</p>
          {group.tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            const hasUpdate = tab.id === "about" && Boolean(update);

            return (
              <button
                key={tab.id}
                data-feature={`settings.${tab.id}`}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "group relative flex w-full items-center gap-2.5 rounded-md px-2.5 py-[calc(0.375rem+var(--ui-density-step)/2)] text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  isActive
                    ? "text-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {isActive ? (
                  <motion.div
                    layoutId="active-settings-tab-bg"
                    transition={{ layout: SPRING_LAYOUT }}
                    className="absolute inset-0 rounded-md bg-muted"
                  />
                ) : null}
                <div
                  className={cn(
                    "relative flex size-4 shrink-0 items-center justify-center",
                    isActive
                      ? "text-foreground"
                      : "text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  {hasUpdate ? (
                    <span
                      aria-hidden
                      className="absolute -right-1 -top-1 size-2 rounded-full bg-red-500 ring-2 ring-background"
                    />
                  ) : null}
                </div>
                <div className="relative min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate">{tab.label}</span>
                    {hasNewFeatures(`settings.${tab.id}`, seenFeatures) ? <NewBadge /> : null}
                    {tab.id === "cli" && cliNeedsAction ? <AttentionDot /> : null}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
