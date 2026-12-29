import { SegmentedControl } from "@/components/motion/segmented-control";
import { Switch } from "@/components/ui/switch";
import { SettingsAppThemes } from "@/features/settings/settings-app-themes";
import { SettingsAppearance } from "@/features/settings/settings-appearance";
import { SettingsColorScheme } from "@/features/settings/settings-color-scheme";
import { SettingsDynamicIsland } from "@/features/settings/settings-dynamic-island";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { SettingsSeasonal } from "@/features/settings/settings-seasonal";
import { SidebarLayoutPicker } from "@/features/settings/sidebar-layout-picker";
import { useActiveCapabilities } from "@/lib/db-selection";
import { useSettingsStore } from "@/lib/settings";

export function SettingsAppearanceTab() {
  const dbThemes = useSettingsStore((state) => state.dbThemes);
  const setDbThemes = useSettingsStore((state) => state.setDbThemes);
  const hideOwnSchemaSelect = useSettingsStore((state) => state.hideOwnSchemaSelect);
  const setHideOwnSchemaSelect = useSettingsStore((state) => state.setHideOwnSchemaSelect);
  const sidebarObjectNav = useSettingsStore((state) => state.sidebarObjectNav);
  const setSidebarObjectNav = useSettingsStore((state) => state.setSidebarObjectNav);
  const sidebarLayout = useSettingsStore((state) => state.sidebarLayout);
  const setSidebarLayout = useSettingsStore((state) => state.setSidebarLayout);
  const { object_storage: objectStorage } = useActiveCapabilities();
  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Darstellung</h2>
      <SettingsGroup title="Farben">
        <SettingsRow settingId="theme" stacked>
          <SettingsColorScheme />
        </SettingsRow>
        <SettingsRow settingId="app-theme" featureId="settings.appearance.themes" stacked>
          <SettingsAppThemes />
        </SettingsRow>
        <SettingsRow settingId="db-themes" featureId="settings.appearance.db-themes">
          <Switch
            checked={dbThemes}
            onCheckedChange={setDbThemes}
            aria-label="Farbe nach Datenbank"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Größe & Navigation">
        <SettingsAppearance />
        <SettingsRow
          settingId="sidebar-layout"
          featureId="settings.appearance.sidebar-layout"
          stacked
        >
          <SidebarLayoutPicker value={sidebarLayout} onChange={setSidebarLayout} />
        </SettingsRow>
        <SettingsRow settingId="sidebar-object-nav" featureId="settings.general.sidebar-object-nav">
          <div
            inert={sidebarLayout === "tree" && !objectStorage}
            className="transition-opacity inert:opacity-40"
          >
            <SegmentedControl
              value={sidebarObjectNav}
              onChange={setSidebarObjectNav}
              label="Objekttypen in der Seitenleiste"
              options={[
                { value: "tabs", label: "Tabbar" },
                { value: "select", label: "Auswahl" },
              ]}
            />
          </div>
        </SettingsRow>
        <SettingsRow settingId="hide-own-schema" featureId="settings.general.hide-own-schema">
          <Switch
            checked={hideOwnSchemaSelect}
            onCheckedChange={setHideOwnSchemaSelect}
            aria-label="Eigenes Schema ohne Auswahl"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Extras">
        <SettingsDynamicIsland />
        <SettingsSeasonal />
      </SettingsGroup>
    </div>
  );
}
