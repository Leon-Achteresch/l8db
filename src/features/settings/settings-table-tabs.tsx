import { Check, Plus } from "lucide-react";
import { SettingsRow } from "@/features/settings/settings-row";
import { useSettingsStore } from "@/lib/settings";
import { CONFIGURABLE_TABLE_DETAIL_TABS } from "@/lib/table-detail-tabs";
import { cn } from "@/lib/utils";

export function SettingsTableTabs() {
  const hidden = useSettingsStore((s) => s.hiddenTableDetailTabs);
  const setVisible = useSettingsStore((s) => s.setTableDetailTabVisible);

  return (
    <SettingsRow settingId="table-tabs" stacked>
      <div className="flex flex-wrap gap-1.5">
        {CONFIGURABLE_TABLE_DETAIL_TABS.map((tab) => {
          const visible = !hidden.includes(tab.id);
          const Icon = visible ? Check : Plus;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={visible}
              aria-label={`${tab.label} anzeigen`}
              onClick={() => setVisible(tab.id, !visible)}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full pr-3 pl-2 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.98]",
                visible
                  ? "bg-secondary font-medium text-foreground hover:bg-secondary/80"
                  : "text-muted-foreground ring-1 ring-border ring-inset hover:bg-muted/60 hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="size-3" />
              {tab.label}
              {tab.entity === "view" ? " (Views)" : ""}
            </button>
          );
        })}
      </div>
    </SettingsRow>
  );
}
