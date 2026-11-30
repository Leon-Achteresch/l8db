import { SourceScope } from "./source-scope";
import { WidgetDetailsContent } from "./widget-details-content";
import { useWidgetDetailsStore } from "./widget-details-store";

export function WidgetDetailsDialog() {
  const source = useWidgetDetailsStore((state) => state.request?.source);
  return (
    <SourceScope source={source}>
      <WidgetDetailsContent />
    </SourceScope>
  );
}
