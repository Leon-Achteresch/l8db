import { useTheme } from "next-themes";
import { SegmentedControl } from "@/components/motion/segmented-control";
import { APP_THEMES, themeSwatch } from "@/lib/app-themes";
import { useSettingsStore } from "@/lib/settings";
import { TABLE_STYLES } from "@/lib/table-style";
import { cn } from "@/lib/utils";
import { OnboardingField } from "./onboarding-field";

export function OnboardingLook() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const mode = resolvedTheme === "dark" ? "dark" : "light";
  const color = useSettingsStore((state) => state[`${mode}Theme`]);
  const setLightTheme = useSettingsStore((state) => state.setLightTheme);
  const setDarkTheme = useSettingsStore((state) => state.setDarkTheme);
  const tableStyle = useSettingsStore((state) => state.tableStyle);
  const setTableStyle = useSettingsStore((state) => state.setTableStyle);
  const uiDensity = useSettingsStore((state) => state.uiDensity);
  const setUiDensity = useSettingsStore((state) => state.setUiDensity);

  return (
    <div className="space-y-6">
      <OnboardingField label="Modus">
        <SegmentedControl
          label="Modus"
          value={theme ?? "system"}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Hell" },
            { value: "dark", label: "Dunkel" },
          ]}
          onChange={setTheme}
        />
      </OnboardingField>
      <OnboardingField label="Farbe">
        <div className="flex flex-wrap gap-2">
          {APP_THEMES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              title={entry.name}
              aria-label={entry.name}
              aria-pressed={entry.id === color}
              onClick={() => {
                setLightTheme(entry.id);
                setDarkTheme(entry.id);
              }}
              className={cn(
                "rounded-full p-1 transition-shadow",
                entry.id === color ? "ring-2 ring-primary" : "hover:ring-2 hover:ring-border",
              )}
            >
              <span
                className="block size-9 rounded-full"
                style={{ background: themeSwatch(entry[mode], mode) }}
              />
            </button>
          ))}
        </div>
      </OnboardingField>
      <OnboardingField label="Tabelle">
        <div className="grid grid-cols-3 gap-2">
          {TABLE_STYLES.map(({ value, label, description }) => (
            <button
              key={value}
              type="button"
              title={description}
              data-table-style={value}
              aria-pressed={value === tableStyle}
              onClick={() => setTableStyle(value)}
              className={cn(
                "truncate rounded-xl px-2 py-2.5 text-xs font-medium transition-colors active:bg-muted",
                value === tableStyle
                  ? "bg-primary/10 ring-2 ring-primary"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </OnboardingField>
      <OnboardingField label="Dichte">
        <SegmentedControl
          label="Dichte"
          value={uiDensity}
          options={[
            { value: "compact", label: "Kompakt" },
            { value: "normal", label: "Standard" },
            { value: "spacious", label: "Großzügig" },
          ]}
          onChange={setUiDensity}
        />
      </OnboardingField>
    </div>
  );
}
