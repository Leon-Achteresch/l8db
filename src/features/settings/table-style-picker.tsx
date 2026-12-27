import { StylePicker } from "@/features/settings/style-picker";
import { TableStylePreview } from "@/features/settings/table-style-preview";
import { TABLE_STYLES, type TableStyle } from "@/lib/table-style";

export function TableStylePicker({
  value,
  onChange,
}: {
  value: TableStyle;
  onChange: (value: TableStyle) => void;
}) {
  return (
    <StylePicker
      label="Tabellenstil"
      attribute="data-table-style"
      className="@min-[30rem]:grid-cols-2 @min-[56rem]:grid-cols-4"
      options={TABLE_STYLES}
      value={value}
      onChange={onChange}
      preview={(style) => <TableStylePreview style={style} />}
    />
  );
}
