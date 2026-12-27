import { SidebarLayoutPreview } from "@/features/settings/sidebar-layout-preview";
import { StylePicker } from "@/features/settings/style-picker";
import { SIDEBAR_LAYOUTS, type SidebarLayout } from "@/lib/sidebar-layout";

export function SidebarLayoutPicker({
  value,
  onChange,
}: {
  value: SidebarLayout;
  onChange: (value: SidebarLayout) => void;
}) {
  return (
    <StylePicker
      label="Seitenleiste"
      attribute="data-sidebar-layout"
      className="@min-[30rem]:grid-cols-2"
      options={SIDEBAR_LAYOUTS}
      value={value}
      onChange={onChange}
      preview={(style) => <SidebarLayoutPreview style={style} />}
    />
  );
}
