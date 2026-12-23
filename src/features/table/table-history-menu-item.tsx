import { CameraIcon } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";

export function TableHistoryMenuItem({ onOpen }: { onOpen: () => void }) {
  const feature = useNewFeatureVisibility<HTMLDivElement>("table.history");
  return (
    <DropdownMenuItem ref={feature.ref} onClick={onOpen}>
      <CameraIcon className="size-3.5" />
      Zeitreise
      {feature.isNew && <NewBadge />}
    </DropdownMenuItem>
  );
}
