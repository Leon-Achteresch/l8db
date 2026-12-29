import { SegmentedControl } from "@/components/motion/segmented-control";
import {
  activeHotkeyProfile,
  HOTKEY_PROFILES,
  type HotkeyProfileId,
  useHotkeysStore,
} from "@/lib/hotkeys";
import { useSettingsStore } from "@/lib/settings";
import { SIDEBAR_LAYOUTS } from "@/lib/sidebar-layout";
import { cn } from "@/lib/utils";
import { OnboardingField } from "./onboarding-field";
import { OnboardingToolLogo } from "./onboarding-tool-logo";
import { ONBOARDING_TOOLS, type OnboardingTool } from "./onboarding-tools";

const KEY_OPTIONS = HOTKEY_PROFILES.map(({ id, label }) => ({
  value: id,
  label: id === "sqldeveloper" ? "SQL Dev" : label,
  title: label,
}));

interface Props {
  tool: OnboardingTool | null;
  onChange: (tool: OnboardingTool | null) => void;
}

export function OnboardingOrigin({ tool, onChange }: Props) {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const setEasyMode = useSettingsStore((state) => state.setEasyMode);
  const sidebarLayout = useSettingsStore((state) => state.sidebarLayout);
  const setSidebarLayout = useSettingsStore((state) => state.setSidebarLayout);
  const overrides = useHotkeysStore((state) => state.overrides);
  const applyProfile = useHotkeysStore((state) => state.applyProfile);

  const pick = (next: OnboardingTool) => {
    if (next.id === tool?.id) return onChange(null);
    setSidebarLayout("tree");
    if (next.keys) applyProfile(next.keys);
    onChange(next);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-2">
        {ONBOARDING_TOOLS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={entry.id === tool?.id}
            onClick={() => pick(entry)}
            className={cn(
              "flex flex-col items-center gap-2 rounded-xl px-2 py-4 text-xs font-medium transition-colors active:bg-muted",
              entry.id === tool?.id
                ? "bg-primary/10 ring-2 ring-primary"
                : "bg-muted/60 hover:bg-muted",
            )}
          >
            <OnboardingToolLogo tool={entry} />
            {entry.label}
          </button>
        ))}
      </div>
      <OnboardingField label="Tasten">
        <SegmentedControl<HotkeyProfileId>
          label="Tasten"
          value={activeHotkeyProfile(overrides)}
          options={KEY_OPTIONS}
          onChange={applyProfile}
        />
      </OnboardingField>
      <div className="grid grid-cols-2 gap-4">
        <OnboardingField label="Seitenleiste">
          <SegmentedControl
            label="Seitenleiste"
            value={sidebarLayout}
            options={SIDEBAR_LAYOUTS}
            onChange={setSidebarLayout}
          />
        </OnboardingField>
        <OnboardingField label="Werkzeuge">
          <SegmentedControl
            label="Werkzeuge"
            value={easyMode ? "easy" : "all"}
            options={[
              { value: "all", label: "Alle" },
              { value: "easy", label: "Einfach" },
            ]}
            onChange={(value) => setEasyMode(value === "easy")}
          />
        </OnboardingField>
      </div>
    </div>
  );
}
