import { FilterBarStylePreview } from "@/features/settings/filter-bar-style-preview";
import { StylePicker } from "@/features/settings/style-picker";
import { FILTER_BAR_STYLES, type FilterBarStyle } from "@/lib/filter-bar-style";

export function FilterBarStylePicker({
  value,
  onChange,
}: {
  value: FilterBarStyle;
  onChange: (value: FilterBarStyle) => void;
}) {
  return (
    <StylePicker
      label="Filterleiste"
      attribute="data-filter-bar-style"
      className="@min-[30rem]:grid-cols-3"
      options={FILTER_BAR_STYLES}
      value={value}
      onChange={onChange}
      preview={(style) => <FilterBarStylePreview style={style} />}
    />
  );
}
