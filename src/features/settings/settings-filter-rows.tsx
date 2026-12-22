import { SegmentedControl } from "@/components/motion/segmented-control";
import { Switch } from "@/components/ui/switch";
import { FilterBarStylePicker } from "@/features/settings/filter-bar-style-picker";
import { SettingsRow } from "@/features/settings/settings-row";
import { useSettingsStore } from "@/lib/settings";

export function SettingsFilterRows() {
  const {
    filterBarStyle,
    filterBarSorting,
    filterBarOrderBy,
    setFilterBarStyle,
    setFilterBarSorting,
    setFilterBarOrderBy,
    tableFilterMode,
    setTableFilterMode,
  } = useSettingsStore();
  return (
    <>
      <SettingsRow settingId="filter-bar-style" featureId="settings.appearance.filter-bar" stacked>
        <FilterBarStylePicker value={filterBarStyle} onChange={setFilterBarStyle} />
      </SettingsRow>
      <SettingsRow settingId="table-filter-mode" featureId="settings.appearance.filter-mode">
        <SegmentedControl
          value={tableFilterMode}
          onChange={setTableFilterMode}
          label="Standardmodus für Tabellenfilter"
          options={[
            { value: "simple", label: "Einfach" },
            { value: "sql", label: "SQL" },
          ]}
        />
      </SettingsRow>
      <SettingsRow settingId="filter-bar-sorting" featureId="settings.appearance.filter-sorting">
        <Switch
          aria-label="Sortierung in der Filterleiste"
          checked={filterBarSorting}
          onCheckedChange={setFilterBarSorting}
        />
      </SettingsRow>
      <SettingsRow settingId="filter-bar-order-by" featureId="settings.appearance.filter-order-by">
        <Switch
          aria-label="ORDER BY neben dem Filter"
          checked={filterBarOrderBy}
          onCheckedChange={setFilterBarOrderBy}
        />
      </SettingsRow>
    </>
  );
}
